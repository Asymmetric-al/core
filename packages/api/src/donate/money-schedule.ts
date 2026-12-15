import { toJson } from "@asym/database/types";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import type { ConnectedAccountSnapshot } from "../stripe/connect";
import {
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  isDeferredEventType,
} from "../stripe/payment-event-types";
import {
  MIN_CALLER_BUDGET_MS,
  runProviderOperation,
} from "./provider-operations/run";
import type {
  PaymentProviderAdapter,
  ProviderOperationRpc,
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

export type MoneyScheduleRpc = (
  fn: string,
  args: JsonObject,
  options?: { signal?: AbortSignal },
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

export type AccountSnapshot = ConnectedAccountSnapshot | Json | null;

export type AccountReader = {
  retrieve: (accountId: string) => Promise<AccountSnapshot>;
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
  status: string | null;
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

type Due = { kind: string; id: string; detail: string | null };

class CallUnfinishedError extends Error {
  constructor(fn: string) {
    super(`deadline_passed ${fn}`);
    this.name = "CallUnfinishedError";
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

const plainObjectSchema = z.object({}).loose();

const unknownAnchorSchema = z.object({
  outcome: z.literal("unknown_anchor"),
});

const closedSnapshotSchema = z.object({
  closed: z.literal(true),
});

const dueRowSchema = z.object({
  kind: z.string(),
  id: z.string(),
  detail: z
    .unknown()
    .optional()
    .transform((value) => {
      const parsed = z.string().safeParse(value);

      return parsed.success ? parsed.data : null;
    }),
});

const dueRowsSchema = z.array(dueRowSchema);

const providerErrorFieldsSchema = z.object({
  statusCode: z.unknown().optional(),
  code: z.unknown().optional(),
  raw: z
    .object({
      statusCode: z.unknown().optional(),
      code: z.unknown().optional(),
    })
    .optional(),
});

type RpcDataHolder = { data?: unknown };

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

const foundNothing = (holder: RpcDataHolder) =>
  unknownAnchorSchema.safeParse(holder.data).success;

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

function readReconcileAnswer(holder: RpcDataHolder): ReconcileAnswer {
  const parsed = reconcileAnswer.safeParse(holder.data);

  if (!parsed.success) {
    throw new Error("reconcile_unrecognized_answer");
  }

  return parsed.data;
}

const flaggedAccount = (answer: ReconcileAnswer) =>
  answer.outcome !== "unknown_anchor" && answer.outcome !== "read_failed";

function dueRows(holder: RpcDataHolder): Due[] | null {
  const parsed = dueRowsSchema.safeParse(holder.data);

  return parsed.success ? parsed.data : null;
}

const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

export type ProviderReadFailure = "access_lost" | "read_failed";

export function classifyProviderReadFailure(
  cause: unknown,
): ProviderReadFailure {
  const parsed = providerErrorFieldsSchema.safeParse(cause);

  if (!parsed.success) {
    return "read_failed";
  }

  const status = parsed.data.statusCode ?? parsed.data.raw?.statusCode;
  const code = parsed.data.code ?? parsed.data.raw?.code;

  return status === 403 && code === "account_invalid"
    ? "access_lost"
    : "read_failed";
}

function isMissingResource(cause: unknown): boolean {
  const parsed = providerErrorFieldsSchema.safeParse(cause);

  if (!parsed.success) {
    return false;
  }

  const status = parsed.data.statusCode ?? parsed.data.raw?.statusCode;
  const code = parsed.data.code ?? parsed.data.raw?.code;

  return status === 404 && code === "resource_missing";
}

const OPERATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cancelOperationIdSchema = z.object({
  cancel_operation_id: z.string().regex(OPERATION_ID),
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

type StepResult = boolean | "deferred";

type EndedComparisonReply =
  | {
      account: string;
      ticket: string;
      payments: ProviderPayment[];
      has_more: boolean;
      listed_at: number;
      missing?: true;
    }
  | {
      account: string;
      ticket: string;
      access_lost: true;
    };

export const INLINE_SEND_BUDGET_MS = 25_000;

export async function sendOneOperation(
  deps: Pick<MoneyScheduleDeps, "rpc" | "paymentAdapter" | "runOperation">,
  operationId: string,
): Promise<{ paymentIntentId: string } | null> {
  const providerRpc: ProviderOperationRpc = (fn, args) => deps.rpc(fn, args);

  const run = await (deps.runOperation ?? runProviderOperation)({
    rpc: providerRpc,
    adapter: deps.paymentAdapter(),
    operationId,
    budgetMs: INLINE_SEND_BUDGET_MS,
  });

  if (!("answer" in run) || run.answer.result !== "succeeded") {
    return null;
  }

  const { report } = run;
  const parsedRecorded = plainObjectSchema.safeParse(report.data);
  const recorded = parsedRecorded.success ? parsedRecorded.data : null;

  return report.error === null &&
    recorded !== null &&
    LINKED.has(String(recorded.outcome)) &&
    recorded.provider_object_id === run.answer.providerObjectId
    ? { paymentIntentId: run.answer.providerObjectId }
    : null;
}

export async function runMoneySchedule(
  deps: MoneyScheduleDeps,
): Promise<{ parts: PartResult[] }> {
  const clock = deps.clock ?? (() => performance.now());
  const started = clock();
  const budget = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  let tickEnded = false;

  const withinBudget = (reserveMs = 0) =>
    !tickEnded && clock() - started + reserveMs < budget;

  const readerReserve = deps.readerDeadlineMs ?? ACCOUNT_READ_DEADLINE_MS;
  const databaseReserve = deps.databaseDeadlineMs ?? DATABASE_CALL_DEADLINE_MS;
  const pageReserve = readerReserve + databaseReserve;
  const operationReserve = databaseReserve + MIN_CALLER_BUDGET_MS;
  const runOperation = deps.runOperation ?? runProviderOperation;

  async function bounded(fn: string, args: JsonObject) {
    const call = await withinDeadline(
      (signal) => deps.rpc(fn, args, { signal }),
      databaseReserve,
    );

    if (call.timedOut) {
      tickEnded = true;
      throw new CallUnfinishedError(fn);
    }

    return call.value;
  }

  let carried: CallUnfinishedError | null = null;

  async function runBoundedOperationRpc(
    fn: string,
    args: JsonObject,
  ): Promise<RpcResponse> {
    try {
      return await bounded(fn, args);
    } catch (error) {
      if (error instanceof CallUnfinishedError) {
        carried = error;
      }

      throw error;
    }
  }

  const operationRpc: ProviderOperationRpc = runBoundedOperationRpc;

  const takeCarried = () => {
    const lost = carried;
    carried = null;

    return lost;
  };

  const everyPartFailed = (error: string | undefined) => ({
    parts: MONEY_SCHEDULE_PARTS.map((partName): PartResult => ({
      part: partName,
      status: "failed",
      handled: 0,
      failures: 0,
      deferred: 0,
      unfinished: 0,
      error,
    })),
  });

  try {
    await bounded("purge_intake_attempts", {});
  } catch (error) {
    if (error instanceof CallUnfinishedError) {
      return everyPartFailed(error.message);
    }
  }

  let due: Due[] | null = null;
  let readError: string | undefined;

  try {
    const read = await bounded("money_due_work", {
      p_limit: deps.limit ?? DEFAULT_LIMIT,
    });

    due = read.error ? null : dueRows(read);
    readError = read.error?.message ?? (due ? undefined : "malformed due work");
  } catch (error) {
    readError = message(error);
  }

  if (!due) {
    return everyPartFailed(readError);
  }

  const rows = due;
  let reader: AccountReader | null = null;
  const accountReader = () => (reader ??= deps.accountReader());
  let payments: PaymentReader | null = null;
  const createPaymentReader = deps.paymentReader;

  const paymentReader = createPaymentReader
    ? () => (payments ??= createPaymentReader())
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

    return flaggedAccount(readReconcileAnswer(flagged));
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
        const listPage: ListPage = { createdGte };

        if (cursor) {
          listPage.startingAfter = cursor;
        }

        page = await paymentReader().list(account, listPage);
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          throw error;
        }

        return await flagLostAccess(accountRow, account);
      }

      if (!withinBudget(databaseReserve)) {
        return "deferred";
      }

      const last = page.payments.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      const pagePayload: JsonObject = {
        payments: page.payments,
        complete,
        next_cursor: complete ? null : last,
        listed_at: listedAt,
        created_gte: createdGte,
        starting_after: cursor,
      };

      if (reconciled.binding_id) {
        pagePayload.binding_id = reconciled.binding_id;
      }

      const compared = await bounded("compare_provider_payments", {
        p_account_id: accountRow,
        p_page: pagePayload,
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
          return true;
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
          break;
        }

        default: {
          throw new Error("comparison_refused unrecognized_answer");
        }
      }
    }

    return "deferred";
  }

  type ReversalPass = { cursor: string | null; createdGte: number | null };

  function reversalList(kind: ReversalKind) {
    const currentReader = paymentReader?.();

    return kind === "refund"
      ? currentReader?.listRefunds
      : currentReader?.listDisputes;
  }

  async function probeReversalPass(
    accountRow: string,
    reconciled: ReconciledAccount,
    kind: ReversalKind,
  ): Promise<ReversalPass | "no_binding"> {
    const probePage: JsonObject = { kind, position: true };

    if (reconciled.binding_id) {
      probePage.binding_id = reconciled.binding_id;
    }

    const probed = await bounded("compare_provider_reversals", {
      p_account_id: accountRow,
      p_page: probePage,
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
        return true;
      }

      pass = position;
    }

    let cursor = pass.cursor;

    const createdGte =
      cursor !== null && pass.createdGte !== null
        ? pass.createdGte
        : Math.floor(Date.now() / 1000) - PROVIDER_REVERSAL_WINDOW_SECONDS;

    while (withinBudget(pageReserve)) {
      let page: {
        items: (ProviderRefund | ProviderDispute)[];
        hasMore: boolean;
      };

      const listedAt = Date.now() / 1000;

      try {
        const listPage: ListPage = { createdGte };

        if (cursor) {
          listPage.startingAfter = cursor;
        }

        page = await list(account, listPage);
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          throw error;
        }

        return await flagLostAccess(accountRow, account);
      }

      if (!withinBudget(databaseReserve)) {
        return "deferred";
      }

      const last = page.items.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      const reversalPage: JsonObject = {
        kind,
        items: page.items,
        complete,
        next_cursor: complete ? null : last,
        listed_at: listedAt,
        created_gte: createdGte,
        starting_after: cursor,
      };

      if (reconciled.binding_id) {
        reversalPage.binding_id = reconciled.binding_id;
      }

      const compared = await bounded("compare_provider_reversals", {
        p_account_id: accountRow,
        p_page: reversalPage,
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
        return true;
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
    const resumed = new Set<ReversalKind>();

    if (reconciled.payments_cursor === null) {
      for (const kind of REVERSAL_KINDS) {
        if (!reversalList(kind)) {
          continue;
        }

        if (!withinBudget(databaseReserve + pageReserve)) {
          return "deferred";
        }

        const pass = await probeReversalPass(accountRow, reconciled, kind);

        if (pass === "no_binding") {
          return true;
        }

        passes.set(kind, pass);

        if (pass.cursor === null) {
          continue;
        }

        const step = await compareAccountReversals(
          accountRow,
          account,
          reconciled,
          kind,
          pass,
        );

        if (step !== true) {
          return step;
        }

        resumed.add(kind);
      }
    }

    const paymentsResult = await compareAccountPayments(
      accountRow,
      account,
      reconciled,
    );

    if (paymentsResult !== "complete") {
      return paymentsResult;
    }

    for (const kind of REVERSAL_KINDS) {
      if (resumed.has(kind)) {
        continue;
      }

      const step = await compareAccountReversals(
        accountRow,
        account,
        reconciled,
        kind,
        passes.get(kind),
      );

      if (step !== true) {
        return step;
      }
    }

    return true;
  }

  async function compareEndedBinding(bindingId: string): Promise<StepResult> {
    const command = (reply: EndedComparisonReply | null) =>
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

    const endedReader = paymentReader();
    const nowMs = Date.now();

    if (nowMs >= expiresAt) {
      return "deferred";
    }

    const listedAt = nowMs / 1000;
    const authorized = { account: plan.account, ticket: plan.ticket };
    let reply: EndedComparisonReply;

    try {
      const page = await withinDeadline(async () => {
        if (plan.kind === "page") {
          const listPage: ListPage = { createdGte: plan.created_gte };

          if (plan.cursor) {
            listPage.startingAfter = plan.cursor;
          }

          return await endedReader.list(plan.account, listPage);
        }

        if (!endedReader.retrieve) {
          throw new Error("targeted_payment_reader_unavailable");
        }

        const payment = await endedReader.retrieve(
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
      } else if (plan.kind === "intent" && isMissingResource(error)) {
        reply = {
          ...authorized,
          missing: true,
          payments: [],
          has_more: false,
          listed_at: listedAt,
        };
      } else {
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

    const parsedRecorded = plainObjectSchema.safeParse(recorded.data);

    if (
      !parsedRecorded.success ||
      !["recorded", "stale", "expired", "access_lost", "unavailable"].includes(
        String(parsedRecorded.data.outcome),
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

    const result: PartResult = {
      part: name,
      status: "idle",
      handled: 0,
      failures: 0,
      deferred: 0,
      unfinished: 0,
    };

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
        if (error instanceof CallUnfinishedError) {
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

  async function settleEvent(
    row: Due,
    apply: (attempt: number) => Promise<{
      data?: unknown;
      error: { code?: string; message: string } | null;
    }>,
  ): Promise<StepResult> {
    const claim = await bounded("claim_provider_event", {
      p_event_id: row.id,
      p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
    });

    const parsedClaimData = plainObjectSchema.safeParse(claim.data);

    if (claim.error || !parsedClaimData.success) {
      return false;
    }

    const claimData = parsedClaimData.data;

    if (claimData.claimed !== true) {
      if (claimData.outcome === "unknown_anchor") {
        return false;
      }

      return claimData.terminal === true ? true : "deferred";
    }

    const attempt = Number(claimData.attempt);
    const applied = await apply(attempt);

    if (!applied.error) {
      return !foundNothing(applied);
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
  }

  let adapter: PaymentProviderAdapter | null = null;
  const parts: PartResult[] = [];

  async function sendQueuedCancel(holder: RpcDataHolder) {
    const parsedCancel = cancelOperationIdSchema.safeParse(holder.data);

    if (!parsedCancel.success) {
      return;
    }

    const operationId = parsedCancel.data.cancel_operation_id;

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
      ["operation", "refund_operation"],
      async (row) => {
        adapter ??= deps.paymentAdapter();
        const activeAdapter = adapter;

        const run = await runOperation({
          rpc: operationRpc,
          adapter: activeAdapter,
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

        const parsedClaimed = plainObjectSchema.safeParse(run.claim.data);

        if (
          parsedClaimed.success &&
          REFUSED_CLAIMS.has(String(parsedClaimed.data.outcome))
        ) {
          return "deferred";
        }

        if (foundNothing(run.claim)) {
          return false;
        }

        return (
          !("report" in run) || (!run.report.error && !foundNothing(run.report))
        );
      },
      () => {
        adapter = deps.paymentAdapter();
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

        return !res.error && !foundNothing(res);
      },
      undefined,
      () => databaseReserve,
    ),
    await part(
      "events",
      ["payment_event", "account_event", "refund_event", "dispute_event"],
      async (row) => {
        if (row.kind === "refund_event" || row.kind === "dispute_event") {
          const kind = row.kind === "refund_event" ? "refund" : "dispute";

          const claim = await bounded(`claim_deferred_${kind}`, {
            p_event_id: row.id,
          });

          const parsedClaim = plainObjectSchema.safeParse(claim.data);

          if (claim.error || !parsedClaim.success || foundNothing(claim)) {
            return false;
          }

          if (parsedClaim.data.claimed !== true) {
            return parsedClaim.data.terminal === true ? true : "deferred";
          }

          const reduced = await bounded(`reduce_deferred_${kind}`, {
            p_event_id: row.id,
            p_attempt: toJson(parsedClaim.data.attempt),
          });

          const parsedReduced = plainObjectSchema.safeParse(reduced.data);

          if (reduced.error || !parsedReduced.success) {
            return false;
          }

          return parsedReduced.data.outcome === "applied" ||
            (kind === "refund" &&
              parsedReduced.data.outcome === "awaiting_staff_posting")
            ? true
            : "deferred";
        }

        if (row.kind === "payment_event") {
          return await settleEvent(row, async (attempt) => {
            const applied = await bounded(
              isDeferredEventType(row.detail ?? "")
                ? "defer_payment_event"
                : "apply_payment_outcome",
              { p_event_id: row.id, p_attempt: attempt },
            );

            if (!applied.error) {
              await sendQueuedCancel(applied);
            }

            return applied;
          });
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
          let snapshot: AccountSnapshot = null;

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
            p_snapshot: toJson(snapshot),
          });
        });
      },
      undefined,
      (row) =>
        EVENT_CALLS * databaseReserve +
        (row.kind === "account_event" ? readerReserve : 0),
    ),
    await part(
      "posting",
      ["auto_post"],
      async (row) => {
        const posted = await bounded("auto_post_staged_gift", {
          p_staged_gift_id: row.id,
        });

        const parsedPosted = plainObjectSchema.safeParse(posted.data);

        if (posted.error || !parsedPosted.success) {
          return false;
        }

        const outcome = String(parsedPosted.data.outcome);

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

        let snapshot: AccountSnapshot = null;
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
          p_snapshot: toJson(snapshot),
        });

        if (res.error) {
          return false;
        }

        const reconciled = readReconcileAnswer(res);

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
          closedSnapshotSchema.safeParse(snapshot).success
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

  return { parts };
}
