import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../../packages/api/tests/fixtures/strict-table-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Json } from "@asym/database/types";

import {
  inboundEmailEnvelopeSchema,
  routeInboundToSupportHub,
  runWithInboundWorkerClient,
} from "../../../../../../packages/api/src/admin/support-hub/inbound-router";

const VALID_ENVELOPE = {
  tenantId: "tenant-give-hope",
  resendEmailId: "rsd_123",
  inboundEmailRowId: "inbound-row-1",
  inboxId: "inbox-1",
  fromAddress: "donor@example.com",
  toAddresses: ["support@givehope.org"],
  subject: "Receipt question",
  inReplyToHeader: null,
  referencesHeaders: [],
  bodyText: "Hi, can you resend my receipt?",
  bodyHtml: null,
  receivedAt: "2026-04-15T12:00:00.000Z",
};

const ROUTED_REPLY = {
  outcome: "routed",
  conversation_id: "conv-inbound-1",
  message_id: "msg-inbound-1",
  created: true,
};

describe("inboundEmailEnvelopeSchema", () => {
  it("accepts the documented envelope shape", () => {
    const result = inboundEmailEnvelopeSchema.safeParse(VALID_ENVELOPE);
    expect(result.success).toBe(true);
  });

  it("rejects envelopes missing the resend email id", () => {
    const result = inboundEmailEnvelopeSchema.safeParse({
      ...VALID_ENVELOPE,
      resendEmailId: "",
    });

    expect(result.success).toBe(false);
  });
});

describe("routeInboundToSupportHub", () => {
  const suspendedId = "tenant-suspended";

  let rpcReply: Json;

  beforeEach(() => {
    rpcReply = ROUTED_REPLY;
  });

  const tenants = strictTableClient({
    tenants: [
      { id: VALID_ENVELOPE.tenantId, status: "active" },
      { id: suspendedId, status: "suspended" },
    ],
  });

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const { origin, pathname, searchParams } = postgrestRequestUrl(input);

    if (origin !== FAKE_SUPABASE_URL) {
      throw new Error(`Unexpected origin ${origin}`);
    }

    if (init?.method === "GET" && pathname === "/rest/v1/tenants") {
      const filter = searchParams.get("id");

      if (
        searchParams.size !== 2 ||
        searchParams.get("select") !== "status" ||
        !filter?.startsWith("eq.")
      ) {
        throw new Error(`Unexpected tenant read ${searchParams}`);
      }

      const { data } = await tenants
        .from("tenants")
        .select("status")
        .eq("id", filter.slice(3));

      return Response.json(data);
    }

    if (
      init?.method !== "POST" ||
      pathname !== "/rest/v1/rpc/inbound_email_route_to_support_hub"
    ) {
      throw new Error(`Unexpected request ${pathname}`);
    }

    return Response.json(rpcReply);
  });

  const workerClient = createFakeSupabaseClient(transport);
  const rpcMock = vi.spyOn(workerClient, "rpc");

  function routeValidEnvelope() {
    return runWithInboundWorkerClient(
      () => workerClient,
      () =>
        routeInboundToSupportHub(
          inboundEmailEnvelopeSchema.parse(VALID_ENVELOPE),
        ),
    );
  }

  afterEach(() => {
    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected router request", { cause: result.value });
      }
    }
  });

  it("refuses a suspended tenant before routing even when another tenant is active", async () => {
    const envelope = inboundEmailEnvelopeSchema.parse({
      ...VALID_ENVELOPE,
      tenantId: suspendedId,
    });

    await expect(
      runWithInboundWorkerClient(
        () => workerClient,
        () => routeInboundToSupportHub(envelope),
      ),
    ).rejects.toThrow(/^inbound_tenant_inactive$/);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(
      transport.mock.calls.map(([input]) =>
        postgrestRequestUrl(input).searchParams.get("id"),
      ),
    ).toEqual([`eq.${suspendedId}`]);
  });

  it("routes a valid envelope into Support Hub persistence", async () => {
    const result = await runWithInboundWorkerClient(
      () => workerClient,
      () =>
        routeInboundToSupportHub(
          inboundEmailEnvelopeSchema.parse(VALID_ENVELOPE),
        ),
    );

    expect(result.status).toBe("routed");
    expect(result.conversationId).toBe("conv-inbound-1");
    expect(result.messageId).toBe("msg-inbound-1");
    expect(result.reason).toBe("created a new Support Hub conversation.");
    expect(rpcMock).toHaveBeenCalledWith(
      "inbound_email_route_to_support_hub",
      expect.objectContaining({
        p_expected_tenant_id: VALID_ENVELOPE.tenantId,
        p_inbound_email_id: VALID_ENVELOPE.inboundEmailRowId,
        p_inbox_id: VALID_ENVELOPE.inboxId,
      }),
    );
  });

  it("routes an email into its existing conversation when the reply reports nothing created", async () => {
    rpcReply = {
      outcome: "routed",
      conversation_id: "conv-thread-3",
      message_id: "msg-inbound-thread-3",
      created: false,
    };

    await expect(routeValidEnvelope()).resolves.toEqual({
      status: "routed",
      conversationId: "conv-thread-3",
      messageId: "msg-inbound-thread-3",
      reason:
        "threaded inbound email into an existing Support Hub conversation.",
    });
    expect(rpcMock).toHaveBeenCalledOnce();
  });

  it("returns only a neutral review result when the routing command holds the email", async () => {
    rpcReply = {
      outcome: "review_pending",
      conversation_id: "private-conversation",
      message_id: "private-message",
      reason: "private routing detail",
    };

    await expect(routeValidEnvelope()).resolves.toEqual({
      status: "review_pending",
      conversationId: null,
      messageId: null,
      reason: "Held for tenant routing review.",
    });
    expect(rpcMock).toHaveBeenCalledOnce();
  });

  it("returns 'skipped' for a malformed envelope", async () => {
    const result = await routeInboundToSupportHub({
      // @ts-expect-error — intentionally malformed
      tenantId: 123,
      resendEmailId: "",
      inboxId: null,
      fromAddress: "",
      toAddresses: [],
      subject: null,
      inReplyToHeader: null,
      referencesHeaders: [],
      bodyText: "",
      bodyHtml: null,
      receivedAt: "",
    });

    expect(result.status).toBe("skipped");
  });

  it.each([
    {
      reply: {
        conversation_id: "conv-reply-7",
        message_id: "msg-reply-7",
        created: false,
      },
      fault: "has no outcome",
      withheld: ["conv-reply-7", "msg-reply-7"],
    },
    {
      reply: {
        outcome: "routed",
        conversation_id: "conv-reply-7",
        message_id: null,
        created: true,
      },
      fault: "is routed with no message id",
      withheld: ["conv-reply-7"],
    },
    {
      reply: {
        outcome: "routed",
        conversation_id: null,
        message_id: "msg-reply-7",
        created: true,
      },
      fault: "is routed with no conversation id",
      withheld: ["msg-reply-7"],
    },
    {
      reply: {
        outcome: "queued",
        conversation_id: "conv-reply-7",
        message_id: "msg-reply-7",
        created: false,
      },
      fault: "names an outcome the function never returns",
      withheld: ["queued", "conv-reply-7", "msg-reply-7"],
    },
    { reply: null, fault: "is JSON null", withheld: [] },
    {
      reply: "msg-reply-7",
      fault: "is a JSON string",
      withheld: ["msg-reply-7"],
    },
    {
      reply: {
        outcome: "routed",
        conversation_id: "conv-reply-7",
        message_id: "msg-reply-7",
        created: "yes",
      },
      fault: "carries created as text",
      withheld: ["yes", "conv-reply-7", "msg-reply-7"],
    },
    {
      reply: {
        outcome: "routed",
        conversation_id: 42,
        message_id: "msg-reply-7",
        created: true,
      },
      fault: "carries a numeric conversation id",
      withheld: ["42", "msg-reply-7"],
    },
  ])(
    "rejects a routing reply that $fault with inbound_route_reply_invalid, without echoing the reply",
    async ({ reply, withheld }) => {
      rpcReply = reply;

      const routing = routeValidEnvelope();

      await expect(routing).rejects.toThrow(/^inbound_route_reply_invalid: /);
      await Promise.all(
        withheld.map((value) => expect(routing).rejects.not.toThrow(value)),
      );
      expect(rpcMock).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      reply: {
        outcome: "tenant_inactive",
        conversation_id: null,
        message_id: null,
        created: false,
      },
      moment: "before any write",
    },
    {
      reply: {
        outcome: "tenant_inactive",
        conversation_id: "conv-reply-7",
        message_id: null,
        created: true,
      },
      moment: "after creating a conversation",
    },
  ])(
    "rejects with inbound_tenant_inactive when the routing reply reports an inactive organization $moment",
    async ({ reply }) => {
      rpcReply = reply;

      await expect(routeValidEnvelope()).rejects.toThrow(
        /^inbound_tenant_inactive$/,
      );
      expect(rpcMock).toHaveBeenCalledOnce();
    },
  );
});
