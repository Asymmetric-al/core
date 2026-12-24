import { answer, claim, methods, operationOutcome } from "./contract";

import type { MoneyScheduleRpc } from "../money-schedule";
import type {
  RecurringProviderAdapter,
  RecurringProviderAnswer,
} from "../recurring-contract";

const LEASE_SECONDS = 120;
const CALL_TIMEOUT_MS = 60_000;
const REPORT_RESERVE_MS = 30_000;
const MIN_SEND_MS = 10_000;
const CALLER_REPORT_RESERVE_MS = 5000;

export const claimArgs = (opId: string) => ({
  p_op: opId,
  p_lease: LEASE_SECONDS,
});

export const reportArgs = (
  opId: string,
  attempt: number,
  result: RecurringProviderAnswer,
) => ({
  p_op: opId,
  p_attempt: attempt,
  p_res: answer.parse(result),
});

export async function runRecurringOperation({
  rpc,
  adapter,
  opId,
  budgetMs = 25_000,
  clock = () => performance.now(),
  onAnswer,
}: {
  rpc: MoneyScheduleRpc;
  adapter: RecurringProviderAdapter;
  opId: string;
  budgetMs?: number;
  clock?: () => number;
  onAnswer?: (answer: RecurringProviderAnswer) => void;
}) {
  const started = clock();
  const reply = await rpc("claim_recurring_op", claimArgs(opId));

  if (reply.error) {
    throw new Error("recurring_claim_failed");
  }

  const response = operationOutcome.parse(reply.data);

  if (response.outcome !== "claimed") {
    return response;
  }

  const op = claim.parse(reply.data);

  if (op.op_id !== opId) {
    throw new Error("recurring_claim_mismatch");
  }

  const deadline = Math.min(
    started + budgetMs - CALLER_REPORT_RESERVE_MS,
    started + LEASE_SECONDS * 1000 - REPORT_RESERVE_MS,
    clock() +
      Math.min(Date.parse(op.lease_at), Date.parse(op.send_deadline)) -
      Date.now() -
      REPORT_RESERVE_MS,
  );

  const remainingMs = () =>
    Math.min(CALL_TIMEOUT_MS, Math.floor(deadline - clock()));

  const timeoutMs = remainingMs();

  let result: RecurringProviderAnswer = {
    result: "not_performed",
    errorCode: "lease_budget_spent",
  };

  if (timeoutMs >= MIN_SEND_MS) {
    try {
      result = answer.parse(
        await adapter[methods[op.request_kind]]({
          account: op.provider_account_id,
          idempotencyKey: op.idem_key,
          params: op.recurring_product_id
            ? { ...op.request, recurring_product_id: op.recurring_product_id }
            : op.request,
          remainingMs,
          timeoutMs,
        }),
      );
    } catch {
      result = { result: "unknown", errorCode: "stripe_unconfirmed" };
    }
  }

  onAnswer?.(result);

  const report = await rpc(
    "record_recurring_op_result",
    reportArgs(opId, op.attempt, result),
  );

  const recorded = operationOutcome.safeParse(report.data);

  if (report.error || !recorded.success) {
    throw new Error("recurring_report_failed");
  }

  return recorded.data;
}
