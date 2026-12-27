import { assert, describe, expect, it, vi } from "vitest";

import { TENANT_A, TENANT_B, recoverableRow } from "./recovery-fixtures";
import { runDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/recovery";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";

import type { WorkflowDispatchInput } from "../../../../../packages/api/src/workflows/dispatch";

describe("ledger-backed dispatch recovery", () => {
  it("keeps a rival scan from sending again while the accepted outcome is being recorded", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const row = recoverableRow();
    table.rows.push(row);

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["receipt"],
      error: null,
    });

    const options = { now: new Date(table.now) };
    const rival = table.client();

    let rivalSummary:
      | Awaited<ReturnType<typeof runDispatchRecoveryScan>>
      | undefined;

    const beforeRecord = async () => {
      rivalSummary = await runDispatchRecoveryScan(
        { client: rival, dispatcher },
        options,
      );
    };

    const owner = table.client(beforeRecord);
    await runDispatchRecoveryScan({ client: owner, dispatcher }, options);
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(rivalSummary).toMatchObject({
      scanned: 1,
      skippedClaimed: 1,
      dispatched: 0,
    });
    expect(row).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 2,
      event_ids: ["receipt"],
    });
  });

  it("reports a thrown handoff and its failed release", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const row = recoverableRow();
    table.rows.push(row);
    table.failedReleaseTenants.add(row.tenant_id);
    table.fault = "update";

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });

    await expect(
      runDispatchRecoveryScan(
        { client: table.client(), dispatcher },
        { now: new Date(table.now) },
      ),
    ).rejects.toMatchObject({
      failures: [
        { operation: "dispatch-request", requestId: row.id },
        { operation: "release-claim", requestId: row.id },
      ],
      summary: { failed: 1, dispatched: 0 },
    });
    expect(dispatcher).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "delivers the later due request after the first release fails (second release fails: %s)",
    async (secondReleaseFails) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const first = recoverableRow();

      const second = recoverableRow({
        id: "66666666-6666-4666-8666-666666666666",
        tenant_id: TENANT_B,
        subject_id: "outbox-2",
      });

      table.rows.push(first, second);
      table.failedReleaseTenants.add(TENANT_A);

      if (secondReleaseFails) {
        table.failedReleaseTenants.add(TENANT_B);
      }

      const dispatcher = vi
        .fn()
        .mockResolvedValueOnce({
          dispatched: true,
          eventIds: ["first"],
          error: null,
        })
        .mockResolvedValueOnce({
          dispatched: true,
          eventIds: ["second"],
          error: null,
        });

      const scan = runDispatchRecoveryScan(
        { client: table.client(), dispatcher },
        { now: new Date(table.now) },
      );

      await expect(scan).rejects.toHaveProperty(
        "failures",
        (secondReleaseFails ? [first, second] : [first]).map((row) => ({
          operation: "release-claim",
          requestId: row.id,
        })),
      );
      expect(second).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 2,
        event_ids: ["second"],
      });
      expect(first).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 2,
        event_ids: ["first"],
      });
      expect(dispatcher).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { send: "an accepted", throws: false },
    { send: "a thrown", throws: true },
  ])(
    "reports $send handoff whose claim another worker took over before its release, and keeps that worker's claim",
    async ({ throws }) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const row = recoverableRow();
      table.rows.push(row);
      table.claimsTakenOver.add(TENANT_A);

      if (throws) {
        table.fault = "update";
      }

      const dispatcher = vi.fn().mockResolvedValue({
        dispatched: true,
        eventIds: ["recovered"],
        error: null,
      });

      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          { now: new Date(table.now) },
        ),
      ).rejects.toHaveProperty("failures", [
        ...(throws
          ? [{ operation: "dispatch-request", requestId: row.id }]
          : []),
        {
          operation: "release-claim",
          requestId: row.id,
          claimNoLongerHeld: true,
        },
      ]);
      expect(row).toMatchObject(
        throws
          ? { status: "failed", event_ids: [] }
          : { status: "dispatched", event_ids: ["recovered"] },
      );
      expect([...table.claims]).toEqual([
        [
          [row.tenant_id, row.subject_type, row.subject_id].join("/"),
          expect.stringMatching(/^bbbbbbbb-/),
        ],
      ]);
    },
  );

  it("reports a discovered message's thrown handoff and its failed release by message and request, then hands over the due gift", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";

    const message = {
      id: "99999999-9999-4999-8999-999999999999",
      tenant_id: TENANT_B,
      resend_email_id: "provider-1",
      initial_dispatch_request_id: null,
    };

    table.inbox.push(message);
    const gift = recoverableRow();
    table.rows.push(gift);
    table.failedReleaseTenants.add(TENANT_B);

    const dispatcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("handoff unavailable"))
      .mockResolvedValueOnce({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });

    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date("2026-06-11T12:00:00.000Z") },
    );

    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      summary: { failed: 1, dispatched: 1 },
    });
    const request = table.rows.find((row) => row.subject_id === message.id);
    assert.isDefined(request);
    expect(message.initial_dispatch_request_id).toBe(request.id);
    await expect(scan).rejects.toHaveProperty("failures", [
      { operation: "dispatch-message", messageId: message.id },
      { operation: "release-claim", requestId: request.id },
    ]);
    expect(gift).toMatchObject({
      status: "dispatched",
      event_ids: ["accepted"],
    });
    expect(dispatcher).toHaveBeenCalledTimes(2);
  });

  it("reports each failed step once, in the order the scan meets it, by operation and record", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.001Z";

    const settings = {
      id: "ffffffff-ffff-4fff-8fff-000000000001",
      tenant_id: TENANT_A,
      connection_verified_at: "2026-06-11T00:00:00.000Z",
      resend_api_key_encrypted: "unreadable-stored-key",
    };

    table.deferredInboxes.push(settings);
    table.inboxFault = "outcome";

    const message = {
      id: "99999999-9999-4999-8999-999999999999",
      tenant_id: TENANT_A,
      resend_email_id: "provider-1",
      initial_dispatch_request_id: null,
    };

    table.inbox.push(message);
    const due = recoverableRow();
    table.rows.push(due);
    table.failedReleaseTenants.add(TENANT_A);

    const dispatcher = vi
      .fn()
      .mockRejectedValue(new Error("handoff unavailable"));

    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date("2026-06-12T00:00:00.000Z") },
    );

    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
    });
    const request = table.rows.find((row) => row.subject_id === message.id);
    assert.isDefined(request);
    await expect(scan).rejects.toHaveProperty("failures", [
      { operation: "record-inbound-outcome", settingsId: settings.id },
      { operation: "dispatch-message", messageId: message.id },
      { operation: "release-claim", requestId: request.id },
      { operation: "dispatch-request", requestId: due.id },
      { operation: "release-claim", requestId: due.id },
    ]);
    expect(dispatcher).toHaveBeenCalledTimes(2);
  });

  it("reports an unreadable due request queue together with the steps that failed before it", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";

    const settings = {
      id: "ffffffff-ffff-4fff-8fff-000000000001",
      tenant_id: TENANT_A,
      connection_verified_at: "2026-06-11T00:00:00.000Z",
      resend_api_key_encrypted: "unreadable-stored-key",
    };

    table.deferredInboxes.push(settings);
    table.inboxFault = "outcome";
    table.rows.push(recoverableRow());
    table.fault = "read";
    const dispatcher = vi.fn();
    using log = vi.spyOn(console, "error").mockImplementation(() => {});

    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date(table.now) },
    );

    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      summary: { scanned: 0, dispatched: 0, failed: 1 },
      failures: [
        { operation: "record-inbound-outcome", settingsId: settings.id },
        { operation: "scan-ledger" },
      ],
      cause: {
        message: "workflow_recovery_scan_failed: scripted storage failure",
      },
    });
    expect(log).toHaveBeenCalledWith("[workflows] recovery_scan_failed");
    expect(table.failureOperation).toBe("read");
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it.each([
    {
      handoff: "is accepted",
      answer: { dispatched: true, eventIds: ["accepted"], error: null },
      rival: false,
      sends: 1,
      counts: { dispatched: 1, failed: 0, skippedClaimed: 0 },
    },
    {
      handoff: "is refused",
      answer: { dispatched: false, eventIds: [], error: "executor refused" },
      rival: false,
      sends: 1,
      counts: { dispatched: 0, failed: 1, skippedClaimed: 0 },
    },
    {
      handoff: "is claimed by another worker",
      answer: { dispatched: true, eventIds: ["accepted"], error: null },
      rival: true,
      sends: 0,
      counts: { dispatched: 0, failed: 0, skippedClaimed: 1 },
    },
  ])(
    "counts a discovered message whose handoff $handoff, and ends the run as succeeded",
    async ({ answer, rival, sends, counts }) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";

      const message = {
        id: "99999999-9999-4999-8999-999999999999",
        tenant_id: TENANT_B,
        resend_email_id: "provider-1",
        initial_dispatch_request_id: null,
      };

      table.inbox.push(message);

      if (rival) {
        table.held = `${TENANT_B}/email_inbound_message/${message.id}`;
      }

      const dispatcher = vi.fn().mockResolvedValue(answer);
      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          { now: new Date("2026-06-11T12:00:00.000Z") },
        ),
      ).resolves.toEqual({ scanned: 1, deadLettered: 0, ...counts });
      expect(dispatcher).toHaveBeenCalledTimes(sends);
    },
  );

  describe("attachment retries that will not be delivered", () => {
    const emailId = "99999999-9999-4999-8999-999999999999";

    const inbound = (overrides: Parameters<typeof recoverableRow>[0]) =>
      recoverableRow({
        product_area: "email",
        workflow_name: "email/inbound-email.process.requested",
        subject_type: "email_inbound_message",
        subject_id: emailId,
        dispatch_attempts: 10,
        ...overrides,
      });

    function exhaustedBatch() {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";

      const retry = inbound({
        idempotency_key: `inbound-email-retry/${emailId}/attachments/attempt-4`,
        context: { retryKind: "attachments" },
      });

      const others = [
        recoverableRow({ id: TENANT_A, dispatch_attempts: 10 }),
        inbound({
          id: TENANT_B,
          idempotency_key: `inbound-email-retry/${emailId}/body/attempt-4`,
          context: { retryKind: "body" },
        }),
        inbound({
          id: emailId,
          idempotency_key: `inbound-email-resume/${emailId}/1`,
        }),
      ];

      table.rows.push(retry, ...others);
      table.retrying.push({
        id: emailId,
        tenant_id: TENANT_A,
        attachment_retrieval_attempts: 4,
      });

      return { table, retry, others, options: { now: new Date(table.now) } };
    }

    const ended = {
      p_expected_tenant_id: TENANT_A,
      p_inbound_email_id: emailId,
      p_status: "failed",
      p_attempts: 5,
      p_count: null,
      p_error: "inbound_attachments_retry_failed",
    };

    it("ends only the attachment retry on its email, once its own dispatch is dead", async () => {
      const { table, retry, others, options } = exhaustedBatch();
      const endedBefore: number[] = [];
      table.beforeDeadLetter = () => {
        endedBefore.push(
          retry.status === "dead_letter" ? 0 : table.endedRetries.length,
        );
      };

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).resolves.toMatchObject({ failed: 0, deadLettered: 4 });

      expect(endedBefore).toEqual([0, 0]);
      expect(table.endedRetries).toEqual([ended]);
      expect(table.claims.size).toBe(0);
      expect([retry, ...others].map((row) => row.status)).toEqual(
        Array.from({ length: 4 }, () => "dead_letter"),
      );
    });

    it("leaves the email alone when another handoff delivers the retry before it is dead", async () => {
      const { table, retry, others, options } = exhaustedBatch();
      table.beforeDeadLetter = () => {
        table.deliverElsewhere(retry, "receipt");
      };

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).resolves.toMatchObject({ failed: 0, deadLettered: 3 });

      expect(table.endedRetries).toEqual([]);
      expect(retry).toMatchObject({
        status: "dispatched",
        event_ids: ["receipt"],
      });
      expect(others.map((row) => row.status)).toEqual(
        others.map(() => "dead_letter"),
      );
    });

    it("waits for a staff handoff that still holds the retry's claim", async () => {
      const { table, retry, options } = exhaustedBatch();
      const claim = `${TENANT_A}/inbound_email_attachments_retry/${emailId}`;
      table.claims.set(claim, TENANT_B);

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).resolves.toMatchObject({
        failed: 0,
        skippedClaimed: 1,
        deadLettered: 3,
      });
      expect(retry.status).toBe("failed");
      expect(table.endedRetries).toEqual([]);
      expect([...table.claims.keys()]).toEqual([claim]);

      table.claims.clear();
      await runDispatchRecoveryScan({ client: table.client() }, options);
      expect(retry.status).toBe("dead_letter");
      expect(table.endedRetries).toEqual([ended]);
    });

    it("leaves the retry alone when its claim is answered without an ID", async () => {
      const { table, retry, options } = exhaustedBatch();
      const client = table.client();
      vi.spyOn(client, "rpc").mockResolvedValue({
        data: { acquired: true, claim_id: null, tenant_id: TENANT_A },
        error: null,
      });

      await expect(
        runDispatchRecoveryScan({ client }, options),
      ).resolves.toMatchObject({ skippedClaimed: 1, deadLettered: 3 });
      expect(retry.status).toBe("failed");
    });

    it("reports a retry claim it could not release", async () => {
      const { table, retry, options } = exhaustedBatch();
      table.failedReleaseTenants.add(TENANT_A);

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).rejects.toMatchObject({
        failures: [{ operation: "release-claim", requestId: retry.id }],
        summary: { failed: 0, deadLettered: 4 },
      });
      expect(table.endedRetries).toEqual([ended]);
    });

    it.each(["emails", "dispatches"] as const)(
      "reports a failed read of the waiting %s and still ends every exhausted dispatch",
      async (fault) => {
        using log = vi.spyOn(console, "error").mockImplementation(() => {});
        const { table, retry, others, options } = exhaustedBatch();
        table.retryScanFault = fault;

        await expect(
          runDispatchRecoveryScan({ client: table.client() }, options),
        ).rejects.toMatchObject({
          failures: [{ operation: "scan-attachment-retries" }],
          summary: { failed: 1, deadLettered: 4 },
        });
        expect(log.mock.calls).toEqual([
          ["[workflows] attachment_retry_scan_failed"],
        ]);
        expect(table.endedRetries).toHaveLength(1);
        expect([retry, ...others].map((row) => row.status)).toEqual(
          Array.from({ length: 4 }, () => "dead_letter"),
        );
      },
    );

    it("ends the email on the next scan when it can't be updated once its dispatch is dead, and still ends the others", async () => {
      using log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { table, retry, others, options } = exhaustedBatch();
      table.retryEndFails = true;

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).rejects.toMatchObject({
        failures: [{ operation: "end-attachment-retry", requestId: retry.id }],
        summary: { failed: 1, deadLettered: 4 },
      });
      expect(log.mock.calls).toEqual([
        ["[workflows] attachment_retry_end_failed", { requestId: retry.id }],
      ]);
      expect([retry, ...others].map((row) => row.status)).toEqual(
        Array.from({ length: 4 }, () => "dead_letter"),
      );
      expect(table.claims.size).toBe(0);

      table.retryEndFails = false;
      await runDispatchRecoveryScan({ client: table.client() }, options);
      expect(table.endedRetries).toEqual([ended]);
      expect(table.retrying).toEqual([]);
    });

    it("reports the newest failures first within a batch of stranded retries", async () => {
      using log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { table, retry, options } = exhaustedBatch();
      retry.status = "dead_letter";
      table.retryEndFails = true;

      const latest = table.receiveRetry(
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          tenant_id: TENANT_B,
          attachment_retrieval_attempts: 2,
        },
        10,
        true,
        table.now,
      );

      await expect(
        runDispatchRecoveryScan({ client: table.client() }, options),
      ).rejects.toMatchObject({
        failures: [
          { operation: "end-attachment-retry", requestId: latest.id },
          { operation: "end-attachment-retry", requestId: retry.id },
        ],
      });
      expect(log).toHaveBeenCalledTimes(2);
    });

    it("looks up the current attempt before limiting a batch with 1,000 newer failures", async () => {
      const { table, retry, options } = exhaustedBatch();
      retry.status = "dead_letter";
      const otherId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      table.retrying.push({
        id: otherId,
        tenant_id: TENANT_B,
        attachment_retrieval_attempts: 1000,
      });

      for (let i = 0; i < 1000; i++) {
        table.rows.push(
          inbound({
            id: `aaaaaaaa-aaaa-4aaa-8bbb-${String(i).padStart(12, "0")}`,
            subject_id: otherId,
            tenant_id: TENANT_B,
            status: "dead_letter",
            idempotency_key: `inbound-email-retry/${otherId}/attachments/attempt-${i}`,
            created_at: "2026-06-11T01:00:00.000Z",
          }),
        );
      }

      await runDispatchRecoveryScan({ client: table.client() }, options);

      expect(table.endedRetries).toEqual([ended]);
      expect(table.retrying.map((row) => row.id)).toEqual([otherId]);
    });

    it.each(["held", "unavailable"])(
      "lets the next tenant progress while a full batch of retry claims stays %s",
      async (fault) => {
        using log = vi.spyOn(console, "error").mockImplementation(() => {});
        const { table, retry, options } = exhaustedBatch();

        const gift = recoverableRow({
          tenant_id: TENANT_B,
          id: TENANT_B,
          next_attempt_at: "2026-06-11T12:00:00.000Z",
        });

        table.rows.splice(1, table.rows.length, gift);

        if (fault === "held") {
          table.staffClaims.add(
            `${TENANT_A}/inbound_email_attachments_retry/${emailId}`,
          );
        } else {
          table.retryClaimFails = true;
        }

        const dispatcher = vi.fn().mockResolvedValue({
          dispatched: true,
          eventIds: ["gift-receipt"],
          error: null,
        });

        const scan = (now: Date) =>
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            { limit: 1, now },
          );

        const firstScan = await Promise.allSettled([scan(options.now)]);

        expect(firstScan).toMatchObject(
          fault === "held"
            ? [{ status: "fulfilled", value: { skippedClaimed: 1 } }]
            : [
                {
                  status: "rejected",
                  reason: {
                    failures: [
                      {
                        operation: "end-attachment-retry",
                        requestId: retry.id,
                      },
                    ],
                  },
                },
              ],
        );
        expect(log).toHaveBeenCalledTimes(fault === "held" ? 0 : 1);
        expect(dispatcher).not.toHaveBeenCalled();

        await expect(
          scan(new Date("2026-06-12T00:30:00.000Z")),
        ).resolves.toMatchObject({ dispatched: 1 });
        expect(gift.status).toBe("dispatched");
        expect(retry).toMatchObject({
          status: "failed",
          dispatch_attempts: 10,
        });
        expect(table.endedRetries).toEqual([]);
      },
    );

    it("keeps a competing delivery when yielding the retry's queue position", async () => {
      const { table, retry, options } = exhaustedBatch();
      table.staffClaims.add(
        `${TENANT_A}/inbound_email_attachments_retry/${emailId}`,
      );
      table.beforeWrite = () => {
        table.beforeWrite = null;
        table.deliverElsewhere(retry, "staff-delivery");
      };

      const previous = retry.next_attempt_at;

      await runDispatchRecoveryScan({ client: table.client() }, options);
      expect(retry).toMatchObject({
        status: "dispatched",
        event_ids: ["staff-delivery"],
        next_attempt_at: previous,
      });
      expect(table.endedRetries).toEqual([]);
    });

    it("finds a dead-lettered retry behind any number of retries still running", async () => {
      const { table, retry, options } = exhaustedBatch();
      retry.status = "dead_letter";
      table.retrying.push(
        ...Array.from({ length: 1000 }, (_, i) => ({
          id: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
          tenant_id: TENANT_A,
          attachment_retrieval_attempts: 1,
        })),
      );

      await runDispatchRecoveryScan({ client: table.client() }, options);

      expect(table.endedRetries).toEqual([ended]);
      expect(table.retrying).toHaveLength(1000);
    });
  });

  describe("dead-letter update failures", () => {
    function mixedBatch() {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const exhausted = recoverableRow({ dispatch_attempts: 10 });

      const due = recoverableRow({
        id: TENANT_B,
        tenant_id: TENANT_B,
        subject_id: "outbox-2",
      });

      table.rows.push(exhausted, due);

      return { table, exhausted, due, options: { now: new Date(table.now) } };
    }

    it("keeps earlier failures when the batch write rejects", async () => {
      const { table, due, options } = mixedBatch();
      const cause = new Error("write interrupted");
      table.beforeWrite = () => {
        throw cause;
      };

      const dispatcher = vi
        .fn()
        .mockRejectedValue(new Error("handoff unavailable"));

      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          options,
        ),
      ).rejects.toMatchObject({
        name: "DispatchRecoveryRunError",
        failures: [
          { operation: "dispatch-request", requestId: due.id },
          { operation: "dead-letter" },
        ],
        cause,
      });
    });

    it.each([
      ["fails", "scripted storage failure", "failed"],
      ["returns no count", "missing affected row count", "dead_letter"],
    ] as const)(
      "dispatches the in-budget row once and rejects when the update %s",
      async (failure, message, exhaustedStatus) => {
        const { table, exhausted, due, options } = mixedBatch();

        if (failure === "fails") {
          table.fault = "deadLetter";
        } else {
          table.omitDeadLetterCount = true;
        }

        const dispatcher = vi.fn().mockResolvedValue({
          dispatched: true,
          eventIds: ["receipt"],
          error: null,
        });

        await expect(
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            options,
          ),
        ).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          failures: [{ operation: "dead-letter" }],
          summary: { scanned: 2, dispatched: 1, failed: 1, deadLettered: 0 },
          cause: {
            message: `workflow_recovery_dead_letter_failed: ${message}`,
          },
        });

        const expectedEnvelope: unknown = expect.objectContaining({
          dispatchRequestId: due.id,
        });

        expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            envelope: expectedEnvelope,
          }),
        );
        expect(due).toMatchObject({
          status: "dispatched",
          dispatch_attempts: 2,
          event_ids: ["receipt"],
        });
        expect(exhausted.status).toBe(exhaustedStatus);
        table.fault = undefined;
        table.omitDeadLetterCount = false;
        const remaining = failure === "fails" ? 1 : 0;
        await expect(
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            options,
          ),
        ).resolves.toEqual({
          scanned: remaining,
          dispatched: 0,
          skippedClaimed: 0,
          failed: 0,
          deadLettered: remaining,
        });
        expect(dispatcher).toHaveBeenCalledOnce();
        expect(exhausted.status).toBe("dead_letter");
      },
    );

    it.each([false, true])(
      "reports each failure once in order when the handoff throws and the dead-letter write fails (release failed: %s)",
      async (releaseFailed) => {
        const { table, due, options } = mixedBatch();
        table.fault = "deadLetter";

        if (releaseFailed) {
          table.failedReleaseTenants.add(due.tenant_id);
        }

        using log = vi.spyOn(console, "error").mockImplementation(() => {});

        const dispatcher = vi
          .fn()
          .mockRejectedValue(new Error("handoff unavailable"));

        await expect(
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            options,
          ),
        ).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          summary: { scanned: 2, dispatched: 0, failed: 2, deadLettered: 0 },
          failures: [
            { operation: "dispatch-request", requestId: due.id },
            ...(releaseFailed
              ? [{ operation: "release-claim", requestId: due.id }]
              : []),
            { operation: "dead-letter" },
          ],
          cause: {
            message:
              "workflow_recovery_dead_letter_failed: scripted storage failure",
          },
        });
        expect(log).toHaveBeenCalledWith(
          "[workflows] recovery_request_failed",
          {
            requestId: due.id,
          },
        );

        const expectedEnvelope: unknown = expect.objectContaining({
          dispatchRequestId: due.id,
        });

        expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            envelope: expectedEnvelope,
          }),
        );
        expect(due).toMatchObject({ status: "failed", event_ids: [] });
      },
    );
  });

  it.each([
    ["fails", "scripted storage failure"],
    ["returns no count", "missing affected row count"],
    ["succeeds", null],
  ] as const)(
    "dispatches every due request once when the dead-letter update %s",
    async (outcome, error) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const exhausted = recoverableRow({ dispatch_attempts: 10 });

      const due = [2, 3, 4].map((n) =>
        recoverableRow({
          id: `22222222-2222-4222-8222-00000000000${n}`,
          tenant_id: `11111111-1111-4111-8111-00000000000${n}`,
          subject_id: `outbox-${n}`,
          idempotency_key: `donation-saga/outbox-${n}`,
        }),
      );

      table.rows.push(exhausted, ...due);

      if (outcome === "fails") {
        table.fault = "deadLetter";
      }

      if (outcome === "returns no count") {
        table.omitDeadLetterCount = true;
      }

      const client = table.client();
      const rpc = vi.spyOn(client, "rpc");

      type DeadLetterPatch = Parameters<
        NonNullable<WorkflowLedgerTable["beforeDeadLetter"]>
      >[0];

      const batch = vi.fn((patch: DeadLetterPatch, exactCount: boolean) => ({
        patch,
        exactCount,
        held: [...table.claims.keys()],
        receipts: due.map((row) => [...row.event_ids]),
      }));

      table.beforeDeadLetter = (patch, exactCount) => {
        batch(patch, exactCount);
      };

      const dispatcher = vi.fn(async ({ envelope }: WorkflowDispatchInput) => ({
        dispatched: true,
        eventIds: [`receipt-${envelope.subject.id}`],
        error: null,
      }));

      const scan = runDispatchRecoveryScan(
        { client, dispatcher },
        { now: new Date(table.now) },
      );

      const expected = error
        ? {
            status: "rejected",
            reason: {
              name: "DispatchRecoveryRunError",
              failures: [{ operation: "dead-letter" }],
              summary: {
                scanned: 4,
                dispatched: 3,
                failed: 1,
                deadLettered: 0,
              },
              cause: {
                message: `workflow_recovery_dead_letter_failed: ${error}`,
              },
            },
          }
        : { status: "fulfilled", value: { deadLettered: 1, dispatched: 3 } };

      await expect(Promise.allSettled([scan])).resolves.toMatchObject([
        expected,
      ]);

      const compareIds = (
        left: string | undefined,
        right: string | undefined,
      ) => {
        if (left === right) {
          return 0;
        }

        return String(left) < String(right) ? -1 : 1;
      };

      expect(
        dispatcher.mock.calls
          .map(([{ envelope }]) => envelope.dispatchRequestId)
          .sort(compareIds),
      ).toEqual(due.map((row) => row.id).sort(compareIds));
      expect(batch).toHaveBeenCalledOnce();
      expect(batch).toHaveReturnedWith({
        patch: { status: "dead_letter", dead_letter_at: table.now },
        exactCount: true,
        held: [],
        receipts: due.map((row) => [`receipt-${row.subject_id}`]),
      });
      expect(rpc).toHaveBeenCalledTimes(due.length * 3);
      const firstBatch = batch.mock.invocationCallOrder[0];
      assert.isDefined(firstBatch);
      expect(rpc.mock.invocationCallOrder.at(-1)).toBeLessThan(firstBatch);

      for (const [index, row] of due.entries()) {
        const start = index * 3;
        const sent = dispatcher.mock.invocationCallOrder[index];
        assert.isDefined(sent);
        expect(rpc.mock.invocationCallOrder[start]).toBeLessThan(sent);
        expect(rpc.mock.invocationCallOrder[start + 1]).toBeGreaterThan(sent);
        expect(dispatcher).toHaveBeenNthCalledWith(index + 1, {
          name: row.workflow_name,
          dedupeId: `${row.workflow_name}:${row.id}`,
          envelope: {
            tenantId: row.tenant_id,
            workflowName: row.workflow_name,
            schemaVersion: 1,
            subject: { type: row.subject_type, id: row.subject_id },
            dispatchRequestId: row.id,
          },
        });
        const claimId: unknown = expect.any(String);
        expect(rpc.mock.calls.slice(start, start + 3)).toEqual([
          [
            "acquire_workflow_work_claim",
            {
              p_tenant_id: row.tenant_id,
              p_subject_type: row.subject_type,
              p_subject_id: row.subject_id,
              p_claimed_by: "dispatch-recovery-scan",
              p_ttl_seconds: 300,
            },
          ],
          [
            "record_workflow_dispatch_outcome",
            {
              p_request_id: row.id,
              p_dispatched: true,
              p_event_ids: [`receipt-${row.subject_id}`],
              p_error_code: null,
              p_error_message: null,
              p_retry_backoff_seconds: null,
              p_attempt_already_counted: false,
            },
          ],
          [
            "release_workflow_work_claim",
            {
              p_tenant_id: row.tenant_id,
              p_claim_id: claimId,
              p_status: "released",
            },
          ],
        ]);
      }

      for (const row of due) {
        expect(row).toMatchObject({
          status: "dispatched",
          event_ids: [`receipt-${row.subject_id}`],
        });
      }

      expect(exhausted.status).toBe(
        outcome === "fails" ? "failed" : "dead_letter",
      );
    },
  );

  it("skips the batch when the only request reaches its limit during this scan", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    table.fault = "deadLetter";
    const batch = vi.fn<() => void>();
    table.beforeDeadLetter = () => {
      batch();
    };

    const row = recoverableRow({ dispatch_attempts: 9 });
    table.rows.push(row);
    const client = table.client();
    const rpc = vi.spyOn(client, "rpc");

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: false,
      eventIds: [],
      error: "executor refused",
    });

    await expect(
      runDispatchRecoveryScan(
        { client, dispatcher },
        { now: new Date(table.now) },
      ),
    ).resolves.toEqual({
      scanned: 1,
      failed: 1,
      skippedClaimed: 0,
      dispatched: 0,
      deadLettered: 0,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "record_workflow_dispatch_outcome", {
      p_request_id: row.id,
      p_dispatched: false,
      p_event_ids: null,
      p_error_code: "workflow_dispatch_failed",
      p_error_message: "executor refused",
      p_retry_backoff_seconds: 60,
      p_attempt_already_counted: false,
    });
    expect(row).toMatchObject({
      status: "failed",
      dispatch_attempts: 10,
      dead_letter_at: null,
    });
    expect(batch).not.toHaveBeenCalled();
    table.fault = undefined;
    table.now = row.next_attempt_at;
    await expect(
      runDispatchRecoveryScan(
        { client, dispatcher },
        { now: new Date(table.now) },
      ),
    ).resolves.toMatchObject({ scanned: 1, deadLettered: 1, dispatched: 0 });
    expect(batch).toHaveBeenCalledOnce();
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(row.status).toBe("dead_letter");
  });

  it("parks only still-recoverable exhausted rows when another writer delivers one after the scan", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const delivered = recoverableRow({ dispatch_attempts: 10 });

    const exhausted = recoverableRow({
      id: TENANT_B,
      tenant_id: TENANT_B,
      dispatch_attempts: 10,
    });

    table.rows.push(delivered, exhausted);
    table.beforeWrite = () => {
      Object.assign(delivered, {
        status: "dispatched",
        dispatched_at: table.now,
        event_ids: ["rival-receipt"],
      });
    };

    const dispatcher = vi.fn();

    const summary = await runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date(table.now) },
    );

    expect(summary.deadLettered).toBe(1);
    expect(delivered).toMatchObject({
      status: "dispatched",
      dead_letter_at: null,
      event_ids: ["rival-receipt"],
    });
    expect(exhausted).toMatchObject({
      status: "dead_letter",
      dead_letter_at: table.now,
    });
    expect(dispatcher).not.toHaveBeenCalled();
  });
});
