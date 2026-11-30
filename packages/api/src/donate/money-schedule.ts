import {
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  isDeferredEventType,
} from "../stripe/payment-event-types";
import {
  MIN_CALLER_BUDGET_MS,
  runProviderOperation,
  type PaymentProviderAdapter,
  type ProviderOperationRpc,
} from "./provider-operations/run";

export const MONEY_SCHEDULE_PARTS = [
  "worker",
  "sweep",
  "events",
  "reconciliation",
] as const;

export type MoneySchedulePart = (typeof MONEY_SCHEDULE_PARTS)[number];

export type MoneyScheduleRpc = (
  fn: string,
  args: Record<string, unknown>,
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
  amount: number;
  amount_received: number;
  currency: string;
  livemode: boolean;
  created: number;
};

export type PaymentReader = {
  list(
    accountId: string,
    page: { startingAfter?: string; createdGte: number },
  ): Promise<{ payments: ProviderPayment[]; hasMore: boolean }>;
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
  clock?: () => number;
};

export type PartResult = {
  part: MoneySchedulePart;
  status: "idle" | "done" | "failed";
  handled: number;
  failures: number;
  deferred: number;
  error?: string;
};

type Due = { kind: string; id: string; detail: string | null };

const CLOSED_ACCOUNT_EVENT = "v2.core.account.closed";
const DEFAULT_LIMIT = 25;
const DEFAULT_BUDGET_MS = 45_000;
export const ACCOUNT_READ_DEADLINE_MS = 10_000;
export const PAYMENT_COMPARISON_WINDOW_SECONDS = 30 * 24 * 60 * 60;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function dueRows(data: unknown): Due[] | null {
  if (!Array.isArray(data)) return null;
  const rows: Due[] = [];
  for (const row of data) {
    if (
      !isRecord(row) ||
      typeof row.kind !== "string" ||
      typeof row.id !== "string"
    )
      return null;
    rows.push({
      kind: row.kind,
      id: row.id,
      detail: typeof row.detail === "string" ? row.detail : null,
    });
  }
  return rows;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function isAccountAccessRefusal(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error.code === "account_invalid") return true;
  return isRecord(error.raw) && error.raw.code === "account_invalid";
}

const REFUSED_CLAIMS = new Set(["organization_inactive", "binding_inactive"]);

const LINKED = new Set(["linked", "already_linked"]);

type StepResult = boolean | "deferred";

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
  if (!("answer" in run) || run.answer.result !== "succeeded") return null;
  const { report } = run;
  const recorded = isRecord(report.data) ? report.data : null;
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
  const withinBudget = (reserveMs = 0) =>
    clock() - started + reserveMs < budget;
  const readerReserve = deps.readerDeadlineMs ?? ACCOUNT_READ_DEADLINE_MS;
  const runOperation = deps.runOperation ?? runProviderOperation;

  await Promise.resolve()
    .then(() => deps.rpc("purge_intake_attempts", {}))
    .catch(() => undefined);

  let due: Due[] | null = null;
  let readError: string | undefined;
  try {
    const read = await deps.rpc("money_due_work", {
      p_limit: deps.limit ?? DEFAULT_LIMIT,
    });
    due = read.error ? null : dueRows(read.data);
    readError = read.error?.message ?? (due ? undefined : "malformed due work");
  } catch (error) {
    readError = message(error);
  }
  if (!due)
    return {
      parts: MONEY_SCHEDULE_PARTS.map((part) => ({
        part,
        status: "failed",
        handled: 0,
        failures: 0,
        deferred: 0,
        error: readError,
      })),
    };

  const rows = due;
  let reader: AccountReader | null = null;
  const accountReader = () => (reader ??= deps.accountReader());
  let payments: PaymentReader | null = null;
  const paymentReader = deps.paymentReader
    ? () => (payments ??= deps.paymentReader!())
    : null;

  async function compareAccountPayments(
    accountRow: string,
    account: string,
    reconciled: unknown,
  ): Promise<boolean> {
    if (!paymentReader) return true;
    let cursor =
      isRecord(reconciled) && typeof reconciled.payments_cursor === "string"
        ? reconciled.payments_cursor
        : null;
    const createdGte =
      Math.floor(Date.now() / 1000) - PAYMENT_COMPARISON_WINDOW_SECONDS;
    while (withinBudget(readerReserve)) {
      const page = await paymentReader().list(account, {
        ...(cursor ? { startingAfter: cursor } : {}),
        createdGte,
      });
      const last = page.payments.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;
      const compared = await deps.rpc("compare_provider_payments", {
        p_account_id: accountRow,
        p_page: {
          payments: page.payments,
          complete,
          next_cursor: complete ? null : last,
        },
      });
      if (compared.error) return false;
      if (complete) return true;
      cursor = last;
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
    };
    if (mine.length === 0) return result;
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
        if (step === "deferred") result.deferred += 1;
        else if (step) result.handled += 1;
        else result.failures += 1;
      } catch (error) {
        result.failures += 1;
        result.error = message(error);
      }
    }
    return result;
  }

  async function settleEvent(
    row: Due,
    apply: (attempt: number) => Promise<{
      error: { code?: string; message: string } | null;
    }>,
  ): Promise<StepResult> {
    const claim = await deps.rpc("claim_provider_event", {
      p_event_id: row.id,
      p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
    });
    if (claim.error || !isRecord(claim.data)) return false;
    if (claim.data.claimed !== true)
      return claim.data.terminal === true ? true : "deferred";
    const attempt = Number(claim.data.attempt);
    const applied = await apply(attempt);
    if (!applied.error) return true;
    if (applied.error.code !== "55000")
      await deps.rpc("record_provider_event_failure", {
        p_event_id: row.id,
        p_attempt: attempt,
        p_error_code: applied.error.code ?? "apply_failed",
        p_error_message: applied.error.message,
        p_retryable: true,
        p_retry_delay_seconds: PAYMENT_EVENT_RETRY_DELAY_SECONDS,
      });
    return false;
  }

  let adapter: PaymentProviderAdapter | null = null;
  const parts: PartResult[] = [];

  parts.push(
    await part(
      "worker",
      ["operation"],
      async (row) => {
        const run = await runOperation({
          rpc: deps.rpc as unknown as ProviderOperationRpc,
          adapter: adapter!,
          operationId: row.id,
          budgetMs: budget - (clock() - started),
        });
        if (run.claim.error) return false;
        const claimed = run.claim.data;
        if (isRecord(claimed) && REFUSED_CLAIMS.has(String(claimed.outcome)))
          return "deferred";
        return !("report" in run && run.report.error);
      },
      () => {
        adapter = deps.paymentAdapter();
      },
      () => MIN_CALLER_BUDGET_MS,
    ),
  );

  parts.push(
    await part("sweep", ["unpaid"], async (row) => {
      const res = await deps.rpc("abandon_unpaid_intake", {
        p_donation_id: row.id,
      });
      return !res.error;
    }),
  );

  parts.push(
    await part(
      "events",
      ["payment_event", "account_event"],
      async (row) => {
        if (row.kind === "payment_event")
          return settleEvent(row, (attempt) =>
            deps.rpc(
              isDeferredEventType(row.detail ?? "")
                ? "defer_payment_event"
                : "apply_payment_outcome",
              { p_event_id: row.id, p_attempt: attempt },
            ),
          );
        const [type = "", account = ""] = (row.detail ?? "").split("|");
        let eventReader: AccountReader | null = null;
        try {
          eventReader = accountReader();
        } catch (error) {
          if (type !== CLOSED_ACCOUNT_EVENT) throw error;
        }
        return settleEvent(row, async (attempt) => {
          let snapshot: unknown = null;
          try {
            snapshot = eventReader ? await eventReader.retrieve(account) : null;
          } catch (error) {
            if (type !== CLOSED_ACCOUNT_EVENT)
              return {
                error: {
                  code: "account_fetch_failed",
                  message: message(error),
                },
              };
          }
          return deps.rpc("apply_account_event", {
            p_event_id: row.id,
            p_attempt: attempt,
            p_snapshot: snapshot,
          });
        });
      },
      undefined,
      (row) => (row.kind === "account_event" ? readerReserve : 0),
    ),
  );

  parts.push(
    await part(
      "reconciliation",
      ["account"],
      async (row) => {
        let snapshot: unknown;
        let readFailed = false;
        let accessLost = false;
        try {
          snapshot = await accountReader().retrieve(row.detail ?? "");
        } catch (error) {
          if (isAccountAccessRefusal(error)) {
            accessLost = true;
            snapshot = { id: row.detail, livemode: false, access_lost: true };
          } else {
            readFailed = true;
            snapshot = { id: row.detail, livemode: false, read_failed: true };
          }
        }
        const res = await deps.rpc("reconcile_payment_account", {
          p_account_id: row.id,
          p_snapshot: snapshot,
        });
        if (res.error || readFailed) return false;
        if (accessLost) return true;
        return compareAccountPayments(row.id, row.detail ?? "", res.data);
      },
      undefined,
      () => readerReserve,
    ),
  );

  return { parts };
}
