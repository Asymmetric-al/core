import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { JsonObject } from "@asym/database/types";
import { workflowSummariesAnswerSchema } from "../../../../../packages/api/src/admin/workflows/summaries-answers";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { strictReadFetch } from "../admin/organization-funds-fixture";
import { rows, summaries } from "./workflow-summary-fixture";

function summaryReadFetch(
  ...args: Parameters<typeof strictReadFetch>
): typeof fetch {
  const [tables, select, rpc] = args;

  const email = z.object({ inboundEmailId: z.string() });

  const audits = tables.support_audit_log?.map((row, index) => ({
    ...row,
    id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
    inbound_email_id:
      email.safeParse(row.metadata).data?.inboundEmailId ?? null,
  }));

  const read = strictReadFetch(
    { ...tables, support_audit_log: audits ?? [] },
    select,
    rpc,
  );

  return (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/support_audit_log") {
      const path = "metadata->>inboundEmailId";
      const filter = url.searchParams.get(path);

      if (!filter?.startsWith("in.(") || !url.searchParams.has("created_at")) {
        throw new Error(
          "Expected an email and time bound on the routing audit",
        );
      }

      url.searchParams.delete(path);
      url.searchParams.set("inbound_email_id", filter);
    }

    if (
      url.pathname === "/rest/v1/support_audit_log" ||
      url.pathname === "/rest/v1/support_messages"
    ) {
      url.searchParams.set(
        "limit",
        String(Math.min(1000, Number(url.searchParams.get("limit") ?? 1000))),
      );
    }

    return read(url, init);
  };
}

describe("inbound routing history in workflow summaries", () => {
  const at = (hour: number) => `2026-12-02T0${hour}:00:00.000Z`;
  const messageEmail = "11111111-1111-4111-8111-111111111111";
  const otherEmail = "22222222-2222-4222-8222-222222222222";
  const firstId = "00000000-0000-4000-8000-000000000001";
  const retryId = "00000000-0000-4000-8000-000000000002";
  const laterId = "00000000-0000-4000-8000-000000000003";
  const otherRunId = "00000000-0000-4000-8000-000000000004";

  function auditRow(
    verb: string,
    dispatchRequestId: string,
    fields: JsonObject = {},
  ) {
    return {
      tenant_id: "tenant-1",
      conversation_id: null,
      verb,
      created_at: at(3),
      metadata: { inboundEmailId: messageEmail, dispatchRequestId, ...fields },
    };
  }

  function witness(
    dispatchId: string,
    outcome: "completed" | "action_required",
  ) {
    return auditRow(
      "inbound_routing_settled",
      dispatchId,
      outcome === "completed"
        ? { outcome, supportMessageId: "message-1" }
        : { outcome, routingReviewId: "review-1" },
    );
  }

  function handoverRead(when: string) {
    const mail = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: messageEmail,
      state: "completed",
      last_error_code: null,
      created_at: at(1),
      dispatched_at: at(2),
    };

    const first = { ...mail, dispatch_request_id: firstId };
    const later = { ...mail, dispatch_request_id: laterId };

    const attachment = {
      ...mail,
      dispatch_request_id: retryId,
      state: "processing",
    };

    const startsLinked = [
      "messages",
      "audit",
      "live",
      "dangling",
      "hidden after link",
    ].includes(when);

    const inbound = {
      tenant_id: "tenant-1",
      id: messageEmail,
      routing_failure_dispatch_id: null,
      support_message_id: startsLinked ? "message-1" : "withdrawn",
    };

    const emails = [
      inbound,
      {
        ...inbound,
        tenant_id: "tenant-2",
        support_message_id: "withdrawn",
      },
      {
        ...inbound,
        id: otherEmail,
        routing_failure_dispatch_id: otherRunId,
        support_message_id: when === "second withdrawal" ? "withdrawn" : null,
      },
    ];

    if (when === "hidden before mail" || when === "pending while hidden") {
      emails.shift();
    }

    let pages = 0;
    let auditPages = 0;

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [],
          support_audit_log: startsLinked
            ? [
                auditRow("inbound_routing_failed", firstId),
                witness(laterId, "completed"),
              ]
            : [],
          support_messages:
            when === "live"
              ? [
                  {
                    tenant_id: "tenant-1",
                    id: "message-1",
                    inbound_email_id: messageEmail,
                  },
                ]
              : [],
          email_inbound_messages: emails,
        },
        (table) => {
          if (table === "support_messages" && when === "hidden after link") {
            emails.shift();
          }

          if (table === "support_audit_log") {
            auditPages += 1;
          }

          if (
            (table === "support_messages" && when === "messages") ||
            (table === "support_audit_log" &&
              when === "audit" &&
              auditPages === 2)
          ) {
            inbound.support_message_id = "withdrawn";
          }
        },
        async () => {
          pages += 1;

          if (when === "pending while hidden") {
            return Response.json([attachment]);
          }

          if (pages === 1) {
            return Response.json([attachment, later, first]);
          }

          if (pages > 2 || when === "refresh fails") {
            return Response.json(
              { message: "private database details" },
              { status: 400 },
            );
          }

          return Response.json([
            {
              ...mail,
              subject_id: otherEmail,
              dispatch_request_id: otherRunId,
              state: "processing",
            },
            attachment,
            later,
            {
              ...first,
              state: "failed",
              last_error_code: "inbound_routing_failed",
            },
          ]);
        },
      ),
    );

    return { read: () => summaries(client), pages: () => pages };
  }

  it("accepts a still private pending email after one summary refresh", async () => {
    const request = handoverRead("pending while hidden");
    const response = await request.read();
    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.summaries).toMatchObject([
      { dispatchRequestId: retryId, state: "processing", lastErrorCode: null },
    ]);
    expect(request.pages()).toBe(2);
  });

  it.each([
    "before audit",
    "audit",
    "messages",
    "hidden before mail",
    "hidden after link",
  ])(
    "uses a fresh page when a handover overlaps the read at %s",
    async (when) => {
      const request = handoverRead(when);
      const response = await request.read();
      const body = workflowSummariesAnswerSchema.parse(await response.json());

      expect(body.summaries).toMatchObject([
        {
          dispatchRequestId: otherRunId,
          state: "failed",
          lastErrorCode: "inbound_routing_failed",
        },
        {
          dispatchRequestId: retryId,
          state: "processing",
          lastErrorCode: null,
        },
        { dispatchRequestId: laterId, state: "completed", lastErrorCode: null },
        {
          dispatchRequestId: firstId,
          state: "failed",
          lastErrorCode: "inbound_routing_failed",
        },
      ]);
      expect(request.pages()).toBe(2);
    },
  );

  it.each([
    ["live", "failed"],
    ["dangling", "unconfirmed"],
  ])(
    "reads the summary page once for a delivery with a %s link",
    async (when, expected) => {
      const request = handoverRead(when);
      const response = await request.read();
      const body = workflowSummariesAnswerSchema.parse(await response.json());

      expect(body.summaries.at(-1)?.state).toBe(expected);
      expect(request.pages()).toBe(1);
    },
  );

  it.each(["refresh fails", "second withdrawal"])(
    "stops after a single refresh and withholds the inconsistent page on %s",
    async (when) => {
      const request = handoverRead(when);

      await expect(request.read()).rejects.toThrow(
        new Error("workflow_summaries_failed: run summaries"),
      );
      expect(request.pages()).toBe(2);
    },
  );

  it("shows routing failure only on the matching unfinished dispatch in the caller's tenant", async () => {
    const inboundId = "11111111-1111-4111-8111-111111111111";
    const foreignId = "22222222-2222-4222-8222-222222222222";

    const email = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: inboundId,
      state: "processing",
      last_error_code: null,
    };

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [],
          support_audit_log: [],
          support_messages: [],
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: inboundId,
              routing_failure_dispatch_id: "current",
              support_message_id: null,
            },
            {
              tenant_id: "tenant-2",
              id: foreignId,
              routing_failure_dispatch_id: "other",
              support_message_id: null,
            },
          ],
        },
        undefined,
        async () =>
          Response.json([
            { ...email, dispatch_request_id: "current" },
            { ...email, dispatch_request_id: "earlier" },
            { ...email, dispatch_request_id: "other", subject_id: foreignId },
            { ...email, dispatch_request_id: "current", state: "completed" },
            { ...email, dispatch_request_id: "current", state: "dispatching" },
            { ...email, dispatch_request_id: "current", state: "retrying" },
            {
              ...email,
              dispatch_request_id: "current",
              state: "action_required",
            },
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(body.summaries).toMatchObject([
      {
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
        notification: { level: "visible" },
      },
      { state: "processing", lastErrorCode: null },
      { state: "processing", lastErrorCode: null },
      { state: "unconfirmed", lastErrorCode: null },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "failed", lastErrorCode: "inbound_routing_failed" },
      { state: "unconfirmed", lastErrorCode: null },
    ]);
  });

  it("keeps the stored result of an email over an earlier routing failure of the same dispatch", async () => {
    const delivered = "11111111-1111-4111-8111-111111111111";
    const held = "22222222-2222-4222-8222-222222222222";
    const released = "33333333-3333-4333-8333-333333333333";

    const dispatchId = (id: string) =>
      `00000000-0000-4000-8000-${id.slice(-12)}`;

    const review = (
      tenant_id: string,
      inbound_email_id: string,
      status: string,
    ) => ({
      tenant_id,
      id: `review-${inbound_email_id}`,
      inbound_email_id,
      status,
      created_at: "2026-12-01T00:00:00.000Z",
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [
            review("tenant-1", delivered, "pending"),
            review("tenant-1", held, "pending"),
            review("tenant-1", released, "resolved"),
            review("tenant-2", released, "pending"),
          ],
          support_audit_log: [
            auditRow("inbound_routing_settled", dispatchId(delivered), {
              inboundEmailId: delivered,
              outcome: "completed",
              supportMessageId: "message-1",
            }),
            auditRow("inbound_routing_settled", dispatchId(held), {
              inboundEmailId: held,
              outcome: "action_required",
              routingReviewId: `review-${held}`,
            }),
          ],
          support_messages: [
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: delivered,
            },
          ],
          email_inbound_messages: [delivered, held, released].map((id) => ({
            tenant_id: "tenant-1",
            id,
            routing_failure_dispatch_id: dispatchId(id),
            support_message_id: id === delivered ? "message-1" : null,
          })),
        },
        undefined,
        async () =>
          Response.json(
            [delivered, held, released].map((id) => ({
              ...rows[0],
              dispatch_request_id: dispatchId(id),
              product_area: "email",
              workflow_name: "email/inbound-email.process.requested",
              subject_type: "email_inbound_message",
              subject_id: id,
              state: "processing",
              last_error_code: null,
            })),
          ),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());

    expect(body.summaries).toMatchObject([
      { subjectId: delivered, state: "completed", lastErrorCode: null },
      { subjectId: held, state: "action_required", lastErrorCode: null },
      {
        subjectId: released,
        state: "failed",
        lastErrorCode: "inbound_routing_failed",
      },
    ]);
  });

  const unavailableReads = [
    ["email_inbound_messages", "initial"],
    ["email_inbound_messages", "withdrawal"],
    ["support_inbound_routing_reviews", "pending"],
    ["support_audit_log", "history"],
    ["support_messages", "delivery"],
  ] as const;

  function interruptedRouting(
    table: string,
    phase: string,
    includeGiving: boolean,
    status = 400,
  ) {
    const run = {
      ...rows[0],
      dispatch_request_id: firstId,
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: messageEmail,
      state: "processing",
      last_error_code: null,
    };

    return createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const probe = searchParams.get("select") === "id,support_message_id";

      if (
        phase === "concurrent outage" &&
        pathname !== `/rest/v1/${table}` &&
        [
          "/rest/v1/support_audit_log",
          "/rest/v1/support_inbound_routing_reviews",
        ].includes(pathname)
      ) {
        return new Response(null, { status: 400 });
      }

      if (
        pathname === `/rest/v1/${table}` &&
        probe === (phase === "withdrawal")
      ) {
        return status === 404
          ? new Response(null, { status })
          : Response.json({ message: "private database details" }, { status });
      }

      if (pathname === "/rest/v1/email_inbound_messages") {
        return Response.json([
          { id: messageEmail, support_message_id: "message-1" },
        ]);
      }

      if (pathname === "/rest/v1/rpc/admin_workflow_run_summaries") {
        return Response.json(includeGiving ? [run, ...rows] : [run]);
      }

      return Response.json([]);
    });
  }

  it.each(unavailableReads)(
    "rejects a failed %s %s read instead of showing the email as processing",
    async (table, phase) => {
      const client = interruptedRouting(table, phase, false);
      await expect(summaries(client)).rejects.toThrow(
        new Error(`workflow_summaries_failed: ${table}`),
      );
    },
  );

  it.each(unavailableReads)(
    "does not return a partial page after a %s %s refusal",
    async (table, phase) => {
      await expect(
        summaries(interruptedRouting(table, phase, true, 403)),
      ).rejects.toMatchObject({ status: 403 });
    },
  );

  it.each(["support_inbound_routing_reviews", "support_audit_log"])(
    "honours a %s refusal even if the other concurrent lookup fails",
    async (table) => {
      const client = interruptedRouting(table, "concurrent outage", true, 403);
      await expect(summaries(client)).rejects.toMatchObject({ status: 403 });
    },
  );

  it.each(unavailableReads)(
    "reports a bodyless 404 from %s %s without discarding the giving row",
    async (table, phase) => {
      const response = await summaries(
        interruptedRouting(table, phase, true, 404),
      );

      const body = workflowSummariesAnswerSchema.parse(await response.json());
      expect(body.routingUnavailable).toBe(true);
      expect(body.summaries.map((row) => row.dispatchRequestId)).toEqual([
        "dispatch-1",
      ]);
    },
  );

  it.each(unavailableReads)(
    "keeps the giving failure and its notification when %s %s is unavailable",
    async (table, phase) => {
      const client = interruptedRouting(table, phase, true);
      const response = await summaries(client);
      const body = workflowSummariesAnswerSchema.parse(await response.json());

      expect(body.routingUnavailable).toBe(true);
      expect(body.summaries).toMatchObject([
        {
          dispatchRequestId: "dispatch-1",
          state: "failed",
          notification: { level: "urgent" },
        },
      ]);
      expect(body.counts).toEqual({ urgent: 1, visible: 0 });
      expect(JSON.stringify(body)).not.toContain(messageEmail);
    },
  );

  it("keeps each routing failure after a retry even when late callbacks fill an audit page", async () => {
    const inboundId = "11111111-1111-4111-8111-111111111111";
    const otherId = "33333333-3333-4333-8333-333333333333";

    const email = {
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: inboundId,
      state: "processing",
      last_error_code: null,
      created_at: "2026-12-02T00:00:00.000Z",
    };

    const audit = (
      dispatchRequestId: string,
      overrides: {
        tenant_id?: string;
        conversation_id?: string;
        verb?: string;
        created_at?: string;
        metadata?: { inboundEmailId: string; dispatchRequestId: string };
      } = {},
    ) => ({
      tenant_id: "tenant-1",
      conversation_id: null,
      verb: "inbound_routing_failed",
      created_at: "2026-12-03T00:00:00.000Z",
      metadata: { inboundEmailId: inboundId, dispatchRequestId },
      ...overrides,
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_inbound_routing_reviews: [
            {
              tenant_id: "tenant-1",
              inbound_email_id: inboundId,
              status: "pending",
              created_at: "2026-12-02T00:00:00.002Z",
            },
          ],
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: inboundId,
              routing_failure_dispatch_id: null,
              support_message_id: "message-1",
            },
            {
              tenant_id: "tenant-1",
              id: otherId,
              routing_failure_dispatch_id: null,
              support_message_id: null,
            },
          ],
          support_messages: [
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: inboundId,
              created_at: "2026-12-02T00:00:00.002Z",
            },
          ],
          support_audit_log: [
            ...Array.from({ length: 1000 }, (_, i) =>
              audit(`old-${i}`, {
                metadata: {
                  inboundEmailId: `older-mail-${i}`,
                  dispatchRequestId: `old-${i}`,
                },
              }),
            ),
            ...Array.from({ length: 1001 }, (_, i) => audit(`same-email-${i}`)),
            audit("first"),
            audit("second", { created_at: email.created_at }),
            audit("foreign", { tenant_id: "tenant-2" }),
            audit("threaded", { conversation_id: "conversation-1" }),
            audit("retried", { verb: "inbound_routing_retry_requested" }),
            audit("stale", { created_at: "2026-11-30T00:00:00.000Z" }),
            audit("moved", {
              metadata: { inboundEmailId: otherId, dispatchRequestId: "moved" },
            }),
            audit("stopped"),
            audit("reviewed"),
            witness(laterId, "completed"),
          ],
        },
        undefined,
        async () =>
          Response.json([
            {
              ...email,
              dispatch_request_id: "first",
              state: "completed",
              created_at: "2026-12-02T00:00:00.001Z",
            },
            { ...email, dispatch_request_id: "second" },
            {
              ...email,
              dispatch_request_id: laterId,
              state: "completed",
              created_at: "2026-12-02T00:00:00.002Z",
            },
            { ...email, dispatch_request_id: "foreign" },
            { ...email, dispatch_request_id: "threaded" },
            { ...email, dispatch_request_id: "retried" },
            { ...email, dispatch_request_id: "stale" },
            { ...email, dispatch_request_id: "moved" },
            { ...email, dispatch_request_id: "stopped", state: "dead_letter" },
            {
              ...email,
              dispatch_request_id: "reviewed",
              state: "action_required",
            },
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());
    expect(
      body.summaries.map((row) => [
        row.dispatchRequestId,
        row.state,
        row.lastErrorCode,
      ]),
    ).toEqual([
      ["first", "failed", "inbound_routing_failed"],
      ["second", "failed", "inbound_routing_failed"],
      [laterId, "completed", null],
      ["foreign", "processing", null],
      ["threaded", "processing", null],
      ["retried", "processing", null],
      ["stale", "processing", null],
      ["moved", "processing", null],
      ["stopped", "dead_letter", null],
      ["reviewed", "failed", "inbound_routing_failed"],
    ]);
  });

  async function routingHistory({
    state,
    marker,
    history,
    runs = [],
    settled = 3,
    messageSubject = messageEmail,
    oldMessages = [],
  }: {
    state: string;
    marker: string | null;
    history: JsonObject[];
    runs?: readonly (readonly [string, number, string])[];
    settled?: number | null;
    messageSubject?: string;
    oldMessages?: JsonObject[];
  }) {
    const held = state === "action_required";

    const run = (id: string, hour: number, runState: string) => ({
      ...rows[0],
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: messageEmail,
      dispatch_request_id: id,
      state: runState,
      attempts: runState === "dispatching" ? 0 : 1,
      last_error_code: null,
      created_at: at(hour),
    });

    const client = createFakeSupabaseClient(
      summaryReadFetch(
        {
          workflow_notification_policies: [],
          support_audit_log: history,
          email_inbound_messages: [
            {
              tenant_id: "tenant-1",
              id: messageEmail,
              routing_failure_dispatch_id: marker,
              support_message_id: held || settled === null ? null : "message-1",
            },
          ],
          support_inbound_routing_reviews:
            held && settled !== null
              ? [
                  {
                    tenant_id: "tenant-1",
                    id: "review-1",
                    inbound_email_id: messageEmail,
                    status: "pending",
                    created_at: at(settled),
                  },
                ]
              : [],
          support_messages: [
            ...oldMessages,
            {
              tenant_id: "tenant-1",
              id: "message-1",
              inbound_email_id: messageSubject,
              created_at: at(settled ?? 0),
              posted_at: at(0),
            },
            {
              tenant_id: "tenant-2",
              id: "message-1",
              inbound_email_id: messageEmail,
              created_at: at(9),
              posted_at: at(9),
            },
          ],
        },
        undefined,
        async () =>
          Response.json([
            ...runs.map(([id, hour, runState]) => run(id, hour, runState)),
            { ...run(otherRunId, 2, "processing"), subject_id: otherEmail },
            run(firstId, 1, state),
          ]),
      ),
    );

    const response = await summaries(client);
    const body = workflowSummariesAnswerSchema.parse(await response.json());

    return new Map(body.summaries.map((row) => [row.dispatchRequestId, row]));
  }

  describe.each(["completed", "action_required"] as const)(
    "when the current email outcome is %s",
    (outcome) => {
      it.each([
        {
          winner: firstId,
          expected: outcome,
          trace: "the original dispatch replayed before the retry was sent",
        },
        {
          winner: retryId,
          expected: "failed",
          trace: "the retry ran without a send receipt",
        },
        {
          winner: null,
          expected: "unconfirmed",
          trace: "the legacy history cannot distinguish those executions",
        },
      ])(
        "shows $expected with a pending attachment retry when $trace",
        async ({ winner, expected }) => {
          const states = await routingHistory({
            marker: firstId,
            runs: [[retryId, 2, "dispatching"]],
            state: outcome,
            history: [
              auditRow("inbound_routing_failed", firstId),
              auditRow("inbound_retry_requested", retryId, {
                kind: "attachments",
              }),
              ...(winner ? [witness(winner, outcome)] : []),
            ],
          });

          expect(states.get(retryId)).toMatchObject({
            state: "dispatching",
            attempts: 0,
            dispatchedAt: null,
            lastErrorCode: null,
          });
          expect(states.get(firstId)).toMatchObject({
            state: expected,
            lastErrorCode:
              expected === "failed" ? "inbound_routing_failed" : null,
            notification: { level: "visible" },
          });
        },
      );

      it("keeps a failed dispatch after an explicit routing handoff before settlement capture", async () => {
        const states = await routingHistory({
          marker: null,
          runs: [[laterId, 2, outcome]],
          state: outcome,
          history: [
            auditRow("inbound_routing_failed", firstId),
            auditRow("inbound_routing_retry_requested", firstId),
          ],
        });

        expect(states.get(firstId)).toMatchObject({
          state: "failed",
          lastErrorCode: "inbound_routing_failed",
        });
        expect(states.get(laterId)?.state).toBe(outcome);
      });

      it("finds the winner even when its dispatch is outside the summary window", async () => {
        const states = await routingHistory({
          marker: firstId,
          state: outcome,
          history: [witness(laterId, outcome)],
        });

        expect(states.get(firstId)?.state).toBe("failed");
      });

      it("does not choose between conflicting records for the same settlement", async () => {
        const states = await routingHistory({
          marker: firstId,
          state: outcome,
          history: [
            witness(firstId, outcome),
            witness(laterId, outcome),
            witness(firstId, outcome),
          ],
        });

        expect(states.get(firstId)).toMatchObject({
          state: "unconfirmed",
          lastErrorCode: null,
          notification: { level: "visible" },
        });
        expect(states.get(firstId)?.notification.reason).toMatch(/which run/i);
      });
    },
  );

  it.each([
    [
      "a foreign tenant",
      { ...witness(firstId, "completed"), tenant_id: "tenant-2" },
    ],
    [
      "a conversation",
      { ...witness(firstId, "completed"), conversation_id: "thread-1" },
    ],
    ["another dispatch subject", witness(otherRunId, "completed")],
    [
      "another email",
      auditRow("inbound_routing_settled", firstId, {
        inboundEmailId: otherEmail,
        outcome: "completed",
        supportMessageId: "message-1",
      }),
    ],
    [
      "another message",
      auditRow("inbound_routing_settled", firstId, {
        outcome: "completed",
        supportMessageId: "message-2",
      }),
    ],
    ["a malformed dispatch", witness("not-a-dispatch", "completed")],
    [
      "a missing message",
      auditRow("inbound_routing_settled", firstId, { outcome: "completed" }),
    ],
    ["the wrong outcome", witness(firstId, "action_required")],
    [
      "a body retry",
      auditRow("inbound_retry_requested", firstId, { kind: "body" }),
    ],
    ["another handoff", auditRow("inbound_routing_retry_requested", laterId)],
  ] as const)("ignores evidence for %s", async (_, evidence) => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      history: [evidence],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  it("finds the current link even when older duplicate messages fill the response limit", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      history: [witness(firstId, "completed")],
      oldMessages: Array.from({ length: 1000 }, (_, i) => ({
        tenant_id: "tenant-1",
        id: `old-${i}`,
        inbound_email_id: messageEmail,
      })),
    });

    expect(states.get(firstId)?.state).toBe("completed");
  });

  it("requires the linked message to belong to this email in this tenant", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "completed",
      messageSubject: otherEmail,
      history: [witness(firstId, "completed")],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  it("keeps the current pending review visible without choosing an unproven run", async () => {
    const states = await routingHistory({
      state: "action_required",
      marker: firstId,
      history: [auditRow("inbound_routing_failed", firstId)],
      runs: [[retryId, 2, "dispatching"]],
    });

    expect(states.get(firstId)).toMatchObject({
      state: "unconfirmed",
      routingReviewPending: true,
      notification: { level: "visible" },
    });
    expect(states.get(retryId)).not.toHaveProperty("routingReviewPending");
  });

  it("does not reuse the witness for an earlier review", async () => {
    const states = await routingHistory({
      marker: firstId,
      state: "action_required",
      history: [
        auditRow("inbound_routing_settled", firstId, {
          outcome: "action_required",
          routingReviewId: "old-review",
        }),
      ],
    });

    expect(states.get(firstId)?.state).toBe("unconfirmed");
  });

  describe.each([
    { evidence: "the email still names it", marker: firstId },
    { evidence: "only the audit log still names it", marker: null },
  ])("when $evidence", ({ marker }) => {
    it.each([
      {
        result: "a later run delivered the email",
        runs: [[laterId, 2, "completed"]],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "completed"],
      },
      {
        result: "a later run delivered the email before this run left progress",
        runs: [[laterId, 2, "completed"]],
        state: "processing",
        settled: 3,
        winner: laterId,
        shown: ["failed", "completed"],
      },
      {
        result:
          "a later run delivered the email and an attachment retry followed",
        runs: [
          [retryId, 4, "processing"],
          [laterId, 2, "completed"],
        ],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "processing", "completed"],
      },
      {
        result:
          "a later run delivered the email and then failed on attachments",
        runs: [[laterId, 2, "failed"]],
        state: "completed",
        settled: 3,
        winner: laterId,
        shown: ["failed", "failed"],
      },
      {
        result: "a later run was held for review",
        runs: [[laterId, 2, "action_required"]],
        state: "action_required",
        settled: 3,
        winner: laterId,
        shown: ["failed", "action_required"],
      },
      {
        result: "its own replay delivered the email before an attachment retry",
        runs: [[retryId, 3, "completed"]],
        state: "completed",
        settled: 2,
        winner: firstId,
        shown: ["completed", "completed"],
      },
      {
        result: "its own replay was held for review before an attachment retry",
        runs: [[retryId, 3, "action_required"]],
        state: "action_required",
        settled: 2,
        winner: firstId,
        shown: ["action_required", "action_required"],
      },
      {
        result: "its own replay delivered the email and no run followed",
        runs: [],
        state: "completed",
        settled: 2,
        winner: firstId,
        shown: ["completed"],
      },
      {
        result: "nothing has settled the email and a later run is unfinished",
        runs: [[laterId, 2, "processing"]],
        state: "processing",
        settled: null,
        winner: null,
        shown: ["failed", "processing"],
      },
    ] as const)(
      "judges a run whose routing failed by who settled the email: $result",
      async ({ runs, state, settled, shown, winner }) => {
        const outcome = state === "action_required" ? state : "completed";

        const states = await routingHistory({
          state,
          settled,
          marker,
          runs,
          history: [
            ...(marker ? [] : [auditRow("inbound_routing_failed", firstId)]),
            ...(winner ? [witness(winner, outcome)] : []),
          ],
        });

        expect(
          [firstId, ...runs.map(([id]) => id)].map(
            (id) => states.get(id)?.state,
          ),
        ).toEqual(shown);
        expect(states.get(firstId)?.lastErrorCode).toBe(
          shown[0] === "failed" ? "inbound_routing_failed" : null,
        );
      },
    );
  });

  describe.each(["completed", "action_required"] as const)(
    "when two dispatches failed routing before one replay reached %s",
    (outcome) => {
      it.each([
        [firstId, outcome, "failed"],
        [laterId, "failed", outcome],
        [null, "unconfirmed", "unconfirmed"],
      ] as const)(
        "credits only the recorded winner %s",
        async (winner, first, later) => {
          const states = await routingHistory({
            marker: laterId,
            state: outcome,
            runs: [[laterId, 2, outcome]],
            history: [
              auditRow("inbound_routing_failed", firstId),
              auditRow("inbound_routing_failed", laterId),
              ...(winner ? [witness(winner, outcome)] : []),
            ],
          });

          expect(states.get(firstId)?.state).toBe(first);
          expect(states.get(laterId)?.state).toBe(later);
        },
      );
    },
  );
});
