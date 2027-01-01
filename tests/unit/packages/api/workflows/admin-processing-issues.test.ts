import { setImmediate } from "node:timers/promises";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { workflowSummariesAnswerSchema } from "../../../../../packages/api/src/admin/workflows/summaries-answers";
import { describe, expect, it } from "vitest";
import { strictReadFetch } from "../admin/organization-funds-fixture";
import { rows, summaries, summaryReadFetch } from "./workflow-summary-fixture";

describe("current inbound processing issues", () => {
  it.each([401, 403])(
    "preserves a later recovery refusal (%i) when the run read fails first",
    async (status) => {
      const client = createFakeSupabaseClient(
        strictReadFetch(
          { workflow_notification_policies: [] },
          undefined,
          async (name) => {
            if (name === "admin_workflow_run_summaries") {
              return Response.json({ message: "run outage" }, { status: 500 });
            }

            expect(name).toBe("admin_inbound_processing_issues");
            await setImmediate();

            return Response.json({ message: "recovery refused" }, { status });
          },
        ),
      );

      await expect(summaries(client)).rejects.toMatchObject({ status });
    },
  );

  it("reads every page of current processing issues independently of 50 unrelated runs", async () => {
    const id = (n: number) =>
      `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

    const issues = Array.from({ length: 101 }, (_, index) => ({
      inbound_email_id: id(index + 1),
      failed_dispatch_id: id(index + 301),
      retry_kind: index === 100 ? "routing" : "body",
      subject: "private subject",
      from_email: "private sender",
      parsed_text: "private body",
    }));

    const cursors: unknown[] = [];
    const asked: unknown[] = [];

    const client = createFakeSupabaseClient(
      strictReadFetch(
        { workflow_notification_policies: [] },
        undefined,
        async (name, params) => {
          if (name === "admin_workflow_run_summaries") {
            return Response.json(
              Array.from({ length: 50 }, (_, index) => ({
                ...rows[0],
                dispatch_request_id: id(index + 501),
              })),
            );
          }

          if (name === "admin_unread_mail_reasons") {
            asked.push(params.p_inbound_email_ids);

            return Response.json([]);
          }

          expect(name).toBe("admin_inbound_processing_issues");
          expect(params.p_tenant_id).toBe("tenant-1");
          cursors.push(params.p_after_id);

          return Response.json(
            cursors.length === 1 ? issues.slice(0, 100) : issues.slice(100),
          );
        },
      ),
    );

    const response = await summaries(client);
    const answer: unknown = await response.json();
    expect(JSON.stringify(answer)).not.toContain("private");
    const parsed = workflowSummariesAnswerSchema.parse(answer);
    expect(parsed.summaries).toHaveLength(50);
    expect(parsed.counts).toEqual({ urgent: 50, visible: 0 });
    expect(cursors).toEqual([null, id(100)]);
    expect(asked).toEqual([
      issues.slice(0, 100).map((issue) => issue.inbound_email_id),
    ]);
    expect(parsed.inboundRecovery?.tenantId).toBe("tenant-1");
    expect(parsed.inboundRecovery?.issues).toHaveLength(101);
    expect(parsed.inboundRecovery?.issues.at(-1)).toEqual({
      inboundEmailRowId: id(101),
      failedDispatchRequestId: id(401),
      kind: "routing",
    });
  });

  it.each(["failed", "repeated"] as const)(
    "rejects a %s recovery page instead of treating missing issues as reconciled",
    async (fault) => {
      const client = createFakeSupabaseClient(
        strictReadFetch(
          { workflow_notification_policies: [] },
          undefined,
          async (name) => {
            if (name === "admin_workflow_run_summaries") {
              return Response.json(rows);
            }

            if (fault === "failed") {
              return Response.json(
                { message: "private failure" },
                { status: 500 },
              );
            }

            const issue = {
              inbound_email_id: "10000000-0000-4000-8000-000000000001",
              failed_dispatch_id: "10000000-0000-4000-8000-000000000002",
              retry_kind: "body",
            };

            return Response.json([issue, issue]);
          },
        ),
      );

      await expect(summaries(client, false)).rejects.toThrow(
        fault === "failed"
          ? "workflow_summaries_failed: inbound processing issues"
          : "workflow_summaries_failed: inbound issue order",
      );
    },
  );

  it("keeps current recovery separate from historical dispatch failures", async () => {
    const id = (n: number) =>
      `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

    const email = (n: number) => ({
      tenant_id: "tenant-1",
      id: id(n),
      body_retrieval_status: "failed",
      routing_failure_dispatch_id: null,
      support_message_id: null,
      subject: "private subject",
      body_text: "private content",
    });

    const run = (n: number, dispatch: number, state = "failed") => ({
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: id(n),
      dispatch_request_id: id(dispatch),
      dispatched_at: "2026-12-01T00:00:01.000Z",
      state,
      last_error_code: null,
    });

    const read = summaryReadFetch(
      {
        workflow_notification_policies: [],
        support_audit_log: [],
        support_messages: [],
        email_inbound_messages: [
          email(1),
          {
            ...email(2),
            body_retrieval_status: "available",
            routing_failure_dispatch_id: id(22),
          },
          {
            ...email(3),
            support_message_id: "linked",
            body_retrieval_status: "available",
          },
          email(4),
          { ...email(5), tenant_id: "tenant-2" },
          email(6),
          {
            ...email(7),
            body_retrieval_status: "pending",
            routing_failure_dispatch_id: id(71),
          },
          { ...email(8), body_retrieval_status: "processing" },
          email(9),
        ],
        support_inbound_routing_reviews: [
          {
            tenant_id: "tenant-1",
            inbound_email_id: id(4),
            status: "pending",
            created_at: "2026-12-01T00:00:01.000Z",
          },
          {
            tenant_id: "tenant-2",
            inbound_email_id: id(1),
            status: "pending",
            created_at: "2026-12-01T00:00:01.000Z",
          },
        ],
      },
      undefined,
      async () =>
        Response.json([
          run(1, 12),
          run(1, 11),
          run(2, 22, "processing"),
          { ...run(2, 21), last_error_code: "inbound_routing_failed" },
          run(3, 31),
          run(4, 41),
          run(5, 51),
          run(6, 62, "dead_letter"),
          run(6, 61),
          run(7, 71, "processing"),
          run(8, 81),
          { ...run(9, 91), workflow_name: "other" },
        ]),
    );

    const client = createFakeSupabaseClient(async (input, init) => {
      if (
        postgrestRequestUrl(input).pathname ===
        "/rest/v1/rpc/admin_unread_mail_reasons"
      ) {
        return Response.json([
          {
            inbound_email_id: id(1),
            reason: "inbound_receiving_message_too_large",
          },
        ]);
      }

      if (
        postgrestRequestUrl(input).pathname ===
        "/rest/v1/rpc/admin_inbound_processing_issues"
      ) {
        return Response.json([
          {
            inbound_email_id: id(1),
            failed_dispatch_id: id(12),
            retry_kind: "body",
          },
          {
            inbound_email_id: id(2),
            failed_dispatch_id: id(22),
            retry_kind: "routing",
          },
        ]);
      }

      return await read(input, init);
    });

    const response = await summaries(client);
    const answer: unknown = await response.json();
    expect(JSON.stringify(answer)).not.toContain("private");

    const { summaries: runs, inboundRecovery } =
      workflowSummariesAnswerSchema.parse(answer);

    expect(inboundRecovery?.issues).toEqual([
      {
        inboundEmailRowId: id(1),
        failedDispatchRequestId: id(12),
        kind: "body",
        reason: "inbound_receiving_message_too_large",
      },
      {
        inboundEmailRowId: id(2),
        failedDispatchRequestId: id(22),
        kind: "routing",
      },
    ]);
    expect(
      runs.filter(
        (row) =>
          row.dispatchRequestId === id(12) || row.dispatchRequestId === id(22),
      ),
    ).toMatchObject([
      { dispatchRequestId: id(12), state: "failed" },
      { dispatchRequestId: id(22), state: "failed" },
    ]);
    expect(JSON.stringify(answer)).not.toContain("inboundRetry");
  });
});
