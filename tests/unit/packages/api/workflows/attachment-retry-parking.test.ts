import { assert, expect, test, vi } from "vitest";

import { TENANT_A, TENANT_B, recoverableRow } from "./recovery-fixtures";
import {
  DispatchRecoveryRunError,
  runDispatchRecoveryScan,
} from "../../../../../packages/api/src/workflows/recovery";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";

const firstScan = Date.parse("2026-06-12T15:30:00.123Z");

function recoveryBatch(count = 1) {
  const table = new WorkflowLedgerTable();
  table.now = "2026-06-12T15:29:00.000Z";
  table.fault = "deadLetter";

  for (let index = 0; index < count; index++) {
    table.receiveRetry(
      {
        id: `99999999-9999-4999-8999-${String(index).padStart(12, "0")}`,
        tenant_id: TENANT_A,
        attachment_retrieval_attempts: 4,
      },
      10,
      false,
      "2026-06-12T15:30:00.121Z",
    );
  }

  const retry = table.rows[0];
  assert.isDefined(retry);

  const dispatcher = vi.fn().mockResolvedValue({
    dispatched: true,
    eventIds: ["gift-receipt"],
    error: null,
  });

  const failedScan = async (turn = 0) => {
    using log = vi.spyOn(console, "error").mockReturnValue(undefined);
    const now = new Date(firstScan + turn * 30 * 60_000);
    table.now = now.toISOString();

    const failure = await runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now },
    ).catch((error: unknown) => error);

    assert.instanceOf(failure, DispatchRecoveryRunError);
    expect(log).toHaveBeenCalledTimes(failure.summary.failed);
    expect(table.endedRetries).toEqual([]);

    return failure;
  };

  return { table, retry, failedScan, dispatcher };
}

test.each([
  { count: 24, sends: [1, 0, 0, 0, 0, 0], failures: [24, 24, 24, 24, 24, 24] },
  { count: 25, sends: [0, 1, 0, 0, 0, 0], failures: [25, 24, 25, 25, 25, 25] },
])(
  "hands off a waiting gift despite $count retries that cannot be parked",
  async ({ count, sends, failures }) => {
    const { table, failedScan, dispatcher } = recoveryBatch(count);

    const gift = recoverableRow({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      tenant_id: TENANT_B,
      next_attempt_at: "2026-06-12T15:30:00.122Z",
    });

    table.rows.push(gift);

    const summaries = [];

    for (let turn = 0; turn < 6; turn++) {
      const failure = await failedScan(turn);
      summaries.push(failure.summary);
      expect(failure.failures).toHaveLength(failure.summary.failed);
      expect(table.claims.size).toBe(0);
    }

    expect(summaries.map((summary) => summary.dispatched)).toEqual(sends);
    expect(summaries.map((summary) => summary.failed)).toEqual(failures);
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(gift).toMatchObject({
      status: "dispatched",
      event_ids: ["gift-receipt"],
    });
    expect(table.retrying).toHaveLength(count);
  },
);

test.each([
  { status: "dispatched", event_ids: ["staff-receipt"] },
  { dispatch_attempts: 11 },
  { next_attempt_at: "2026-06-12T15:31:00.000Z" },
])("preserves a concurrent change when parking fails (%j)", async (change) => {
  const { table, retry, failedScan } = recoveryBatch();
  const expected = { ...retry, ...change };
  table.beforeDeadLetter = () => {
    Object.assign(retry, change);
  };

  const failure = await failedScan();
  expect(failure).toMatchObject({
    failures: [{ operation: "end-attachment-retry", requestId: retry.id }],
    summary: { failed: 1, skippedClaimed: 0, deadLettered: 0 },
  });
  expect(retry).toEqual(expected);
  expect(table.claims.size).toBe(0);
});

test("does not reschedule a parked request if the email update fails", async () => {
  const { table, retry, failedScan } = recoveryBatch();
  table.fault = undefined;
  table.retryEndFails = true;
  const writes: string[] = [];
  table.beforeWrite = () => {
    writes.push(retry.status);
  };

  const failure = await failedScan();
  expect(failure.summary).toMatchObject({ failed: 1, deadLettered: 1 });
  expect(writes).toEqual(["failed"]);
  expect(retry.status).toBe("dead_letter");
  expect(table.claims.size).toBe(0);
});

test("still reports a lost claim when parking and yielding both reject", async () => {
  const { table, retry, failedScan } = recoveryBatch();
  table.claimsTakenOver.add(TENANT_A);
  table.beforeDeadLetter = () => {
    throw new Error("parking unavailable");
  };

  let yields = 0;
  table.beforeWrite = () => {
    yields++;
    throw new Error("reschedule unavailable");
  };

  const failure = await failedScan();
  expect(failure).toMatchObject({
    failures: [
      { operation: "end-attachment-retry", requestId: retry.id },
      {
        operation: "release-claim",
        requestId: retry.id,
        claimNoLongerHeld: true,
      },
    ],
    summary: { failed: 1, skippedClaimed: 0, deadLettered: 0 },
  });
  expect(yields).toBe(1);
  expect(retry).toMatchObject({ status: "failed", dispatch_attempts: 10 });
});
