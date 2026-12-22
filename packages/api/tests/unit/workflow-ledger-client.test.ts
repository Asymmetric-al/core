import { expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import {
  recoverInboundReplies,
  resumeDeferredInboundRecovery,
} from "../../src/email/inbound-recovery";
import { withTenant } from "../../src/identity";
import type {
  RecoveryTables,
  WorkflowRecoveryClient,
} from "../../src/workflows/ledger-client";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { WorkflowLedgerTable } from "../oracles/workflow-ledger-table";

import type { Json } from "@asym/database/types";

const tenant = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const verifiedAt = "2026-06-11T00:00:00.000Z";

test("refuses a short outcome command before the caller awaits it", () => {
  const table = new WorkflowLedgerTable();

  const reply = table.client().rpc("record_workflow_dispatch_outcome", {
    p_request_id: tenant,
    p_dispatched: true,
    p_event_ids: ["sent"],
  });

  expect(reply).toMatchObject({ data: null, error: { code: "PGRST202" } });
  expect(table.writes).toEqual([]);
});

test("uses both tenant and message id when looking up the inbound handoff", async () => {
  const table = new WorkflowLedgerTable();
  table.inbox.push(
    {
      id: "message",
      tenant_id: other,
      resend_email_id: "one",
      initial_dispatch_request_id: "foreign",
    },
    {
      id: "message",
      tenant_id: tenant,
      resend_email_id: "two",
      initial_dispatch_request_id: "owned",
    },
  );

  const link = await table
    .client()
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", "message")
    .eq("tenant_id", tenant)
    .maybeSingle();

  expect(link).toEqual({
    data: { initial_dispatch_request_id: "owned" },
    error: null,
  });
});

test("rejects a foreign claim before invoking the injected client", async () => {
  const table = new WorkflowLedgerTable();
  table.now = verifiedAt;
  await expect(
    withTenant(
      tenant,
      (guard) =>
        guard.rpc("acquire_workflow_work_claim", {
          p_tenant_id: other,
          p_subject_type: "message",
          p_subject_id: "one",
          p_claimed_by: "worker",
        }),
      table.client(),
    ),
  ).rejects.toThrow("was given another tenant");
  expect(table.claims.size).toBe(0);
});

test("uses the supplied SDK client for the default inbound store and refuses a foreign receipt", async () => {
  const writes: { path: string; body: Json }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/tenants") {
      return Response.json([{ status: "active" }]);
    }

    writes.push({
      path: url.pathname,
      body: await parsePostgrestJsonBody(init, z.json()),
    });

    return Response.json({ stored: true, tenant_id: other, id: "foreign" });
  });

  const received = new Date().toISOString();
  const dispatched: string[] = [];

  await expect(
    recoverInboundReplies(client, tenant, verifiedAt, "unused", undefined, {
      listReceivedEmails: async () => ({
        complete: true,
        messages: [
          {
            id: "mail",
            message_id: "header",
            from: "sender@example.org",
            to: ["team@example.org"],
            cc: null,
            bcc: null,
            subject: "Hello",
            received_for: [],
            created_at: received,
            reply_to: null,
            attachments: [],
          },
        ],
      }),
      dispatchInboundMessage: async (_client, _tenant, id) => {
        dispatched.push(id);

        return { outcome: "held" };
      },
    }),
  ).rejects.toThrow("Inbound recovery incomplete");
  expect(dispatched).toEqual([]);
  expect(writes).toEqual([
    {
      path: "/rest/v1/rpc/mail_inbound_store",
      body: {
        p_message: {
          resend_email_id: "mail",
          event_id: `recovery/${tenant}/mail`,
          from_email: "sender@example.org",
          subject: "Hello",
          to_recipients: ["team@example.org"],
          cc_recipients: [],
          bcc_recipients: [],
          received_at: received,
          recovery_tenant_id: tenant,
          recovery_verified_at: verifiedAt,
        },
      },
    },
  ]);
});

test("checks each recovery relation against its generated SDK builder", () => {
  const sdk = createFakeSupabaseClient(async () => {
    throw new Error("building a query must not send it");
  }) satisfies WorkflowRecoveryClient;

  expectTypeOf(sdk.from("workflow_dispatch_requests")).toExtend<
    RecoveryTables["workflow_dispatch_requests"]
  >();
  expectTypeOf(sdk.from("email_inbound_messages")).toExtend<
    RecoveryTables["email_inbound_messages"]
  >();
  expectTypeOf(sdk.from("tenants")).toExtend<RecoveryTables["tenants"]>();
  expectTypeOf(sdk.from("tenant_email_settings")).toExtend<
    RecoveryTables["tenant_email_settings"]
  >();
  expectTypeOf(
    new WorkflowLedgerTable().client(),
  ).toExtend<WorkflowRecoveryClient>();
});

test("scans only connected, verified inboxes and reports a refused outcome", async () => {
  const filters: string[] = [];
  const outcomes: Json[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/tenant_email_settings") {
      filters.push(
        ...url.searchParams.getAll("connection_verified_at"),
        ...url.searchParams.getAll("resend_api_key_encrypted"),
        ...url.searchParams.getAll("tenants.status"),
        ...url.searchParams.getAll("is_connected"),
        ...url.searchParams.getAll("last_error"),
      );

      return Response.json([
        {
          id: "inbox",
          tenant_id: tenant,
          connection_verified_at: verifiedAt,
          resend_api_key_encrypted: "unreadable",
        },
      ]);
    }

    if (
      url.pathname === "/rest/v1/rpc/mark_tenant_email_settings_inbound_proven"
    ) {
      outcomes.push(await parsePostgrestJsonBody(init, z.json()));

      return Response.json({ message: "unavailable" }, { status: 503 });
    }

    throw new Error("unexpected storage operation");
  });

  await expect(
    resumeDeferredInboundRecovery(client, new Date(verifiedAt), 3, {
      decryptResendApiKey: () => {
        throw new Error("unreadable");
      },
    }),
  ).rejects.toMatchObject({
    failures: [{ operation: "record-inbound-outcome", settingsId: "inbox" }],
  });
  expect(filters).toEqual([
    "not.is.null",
    "not.is.null",
    "eq.active",
    "eq.true",
    "eq.inbound_recovery_pending",
  ]);
  expect(outcomes).toEqual([
    {
      p_settings_id: "inbox",
      p_connection_verified_at: verifiedAt,
      p_outcome: "incomplete",
    },
  ]);
});

test("requires an explicit mail store and returns its receipt without claiming work", async () => {
  const table = new WorkflowLedgerTable();
  const client = table.client();

  const message = {
    p_message: { recovery_tenant_id: tenant, resend_email_id: "mail" },
  };

  expect(() => client.rpc("mail_inbound_store", message)).toThrow(
    "unmodelled ledger RPC mail_inbound_store",
  );

  const writes: Json[] = [];

  table.storeInbound = async (args) => {
    writes.push(args);

    return {
      success: true,
      count: null,
      status: 200,
      statusText: "OK",
      data: { stored: true, tenant_id: tenant, id: "message" },
      error: null,
    };
  };

  const reply = await client.rpc("mail_inbound_store", message);

  expect(writes).toEqual([message]);
  expect(reply.data).toEqual({
    stored: true,
    tenant_id: tenant,
    id: "message",
  });
  expect(table.claims.size).toBe(0);
});
