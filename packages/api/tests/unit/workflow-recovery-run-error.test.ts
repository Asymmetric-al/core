import { serializeError } from "inngest";
import { describe, expect, it, test, vi } from "vitest";

import {
  DispatchRecoveryRunError,
  runDispatchRecoveryScan,
} from "../../src/workflows/recovery";
import { WorkflowLedgerTable } from "../oracles/workflow-ledger-table";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const SETTINGS_ID = "ffffffff-ffff-4fff-8fff-000000000001";

const SUMMARY = {
  scanned: 0,
  dispatched: 0,
  failed: 0,
  skippedClaimed: 0,
  deadLettered: 0,
};

test("accepts only the current deferred inbox verification instant, even within a millisecond", async () => {
  const table = new WorkflowLedgerTable();
  table.deferredInboxes.push({
    id: SETTINGS_ID,
    tenant_id: TENANT_ID,
    connection_verified_at: "2026-06-11T00:00:00.123002Z",
    resend_api_key_encrypted: "unreadable-stored-key",
  });

  const mark = async (verifiedAt: string) => {
    const { data, error } = await table
      .client()
      .rpc("mark_tenant_email_settings_inbound_proven", {
        p_settings_id: SETTINGS_ID,
        p_connection_verified_at: verifiedAt,
        p_outcome: "recovered",
      });

    expect(error).toBeNull();

    return data;
  };

  await expect(mark("2026-06-11T00:00:00.123001Z")).resolves.toBe(false);
  expect(table.inboxOutcomes).toEqual([]);
  await expect(mark("2026-06-11T01:00:00.123002+01:00")).resolves.toBe(true);
  await expect(mark("2026-06-11T00:00:00.123002Z")).resolves.toBe(false);
  expect(table.inboxOutcomes).toEqual([
    { settingsId: SETTINGS_ID, outcome: "recovered" },
  ]);
});

describe("a failed recovery run as the workflow SDK serialises it", () => {
  it("names each failed step by operation and record id in the message the SDK keeps", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    table.deferredInboxes.push({
      id: SETTINGS_ID,
      tenant_id: TENANT_ID,
      connection_verified_at: "2026-06-11T00:00:00.000Z",
      resend_api_key_encrypted: "unreadable-stored-key",
    });
    table.inboxFault = "outcome";

    const request = table.seedStored({
      tenantId: TENANT_ID,
      productArea: "donations",
      workflowName: "donations/saga.recovery.requested",
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      idempotencyKey: "donation-saga/outbox-1",
      context: {},
    });

    table.claimsTakenOver.add(TENANT_ID);

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });

    const failure = await runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date(table.now) },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DispatchRecoveryRunError);
    const serialized = serializeError(failure);
    expect(Object.keys(serialized).sort()).toEqual(
      ["__serialized", "message", "name", "stack"].sort(),
    );
    expect(serialized).toMatchObject({
      name: "DispatchRecoveryRunError",
      message:
        "workflow_recovery_run_failed: 2 step(s) failed for a cause that is not a row's own: " +
        `record-inbound-outcome ${SETTINGS_ID}; ` +
        `release-claim ${request.id} (claim no longer held)`,
    });
  });

  it("lists the first ten failed steps and counts the rest, so the message stays under 1,000 characters", () => {
    const failures = Array.from({ length: 25 }, (_, index) => ({
      operation: "release-claim" as const,
      requestId: `${String(index).padStart(2, "0")}-${"9".repeat(200)}`,
      claimNoLongerHeld: true as const,
    }));

    const { message } = serializeError(
      new DispatchRecoveryRunError(SUMMARY, failures),
    );

    expect(message.length).toBeLessThan(1000);
    expect(message).toMatch(
      /^workflow_recovery_run_failed: 25 step\(s\) failed for a cause that is not a row's own: /,
    );
    const listed = message.split(": ").slice(2).join(": ").split("; ");
    expect(listed).toHaveLength(11);
    expect(listed.slice(0, 10)).toEqual(
      failures
        .slice(0, 10)
        .map(
          (failure) =>
            `release-claim ${failure.requestId.slice(0, 36)} (claim no longer held)`,
        ),
    );
    expect(listed[10]).toBe("and 15 more");
  });

  it("names a step that concerns an inbound message by its message id", () => {
    const { message } = serializeError(
      new DispatchRecoveryRunError(SUMMARY, [
        {
          operation: "dispatch-message",
          messageId: "77777777-7777-4777-8777-777777777777",
        },
      ]),
    );

    expect(message).toBe(
      "workflow_recovery_run_failed: 1 step(s) failed for a cause that is not a row's own: dispatch-message 77777777-7777-4777-8777-777777777777",
    );
  });

  it("names a step that concerns a list by its operation alone", () => {
    const { message } = serializeError(
      new DispatchRecoveryRunError(SUMMARY, [
        { operation: "resume-inbound" },
        { operation: "scan-inbox" },
        { operation: "scan-ledger" },
      ]),
    );

    expect(message).toBe(
      "workflow_recovery_run_failed: 3 step(s) failed for a cause that is not a row's own: resume-inbound; scan-inbox; scan-ledger",
    );
  });
});
