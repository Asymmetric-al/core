import { describe, expect, it, vi } from "vitest";

import { TENANT_A, TENANT_B, recoverableRow } from "./recovery-fixtures";
import { runDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/recovery";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";

describe("ledger-backed dispatch recovery", () => {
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
        const { table, retry } = exhaustedBatch();

        const gift = recoverableRow({
          tenant_id: TENANT_B,
          id: TENANT_B,
          next_attempt_at: "2026-06-12T00:00:59.999Z",
        });

        table.rows.splice(1, table.rows.length, gift);

        if (fault === "held") {
          table.staffClaims.add(
            `${TENANT_A}/inbound_email_attachments_retry/${emailId}`,
          );
        } else {
          table.retryClaimFails = true;
        }

        const claimsAtSend: string[][] = [];

        const dispatcher = vi.fn(() => {
          claimsAtSend.push([...table.claims.keys()]);

          return Promise.resolve({
            dispatched: true,
            eventIds: ["gift-receipt"],
            error: null,
          });
        });

        const scan = (now: string) => {
          table.now = now;

          return runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            { limit: 1, now: new Date(now) },
          );
        };

        const firstScan = await Promise.allSettled([
          scan("2026-06-12T00:01:00.000Z"),
        ]);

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

        await expect(scan("2026-06-12T00:31:00.000Z")).resolves.toMatchObject({
          dispatched: 1,
        });
        expect(gift.status).toBe("dispatched");
        expect(claimsAtSend).toEqual([
          [`${TENANT_B}/donation_saga_outbox/outbox-1`],
        ]);
        expect(table.claims.size).toBe(0);
        expect(retry).toMatchObject({
          status: "failed",
          dispatch_attempts: 10,
        });
        expect(table.endedRetries).toEqual([]);

        table.staffClaims.clear();
        table.retryClaimFails = false;
        await expect(scan("2026-06-12T01:01:00.000Z")).resolves.toMatchObject({
          deadLettered: 1,
        });
        expect(retry.status).toBe("dead_letter");
        expect(table.endedRetries).toEqual([ended]);
        expect(dispatcher).toHaveBeenCalledOnce();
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
});
