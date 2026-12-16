import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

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
  const workerClient = createFakeSupabaseClient(async (input) => {
    const { pathname } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/tenants") {
      return Response.json([{ status: "active" }]);
    }

    if (pathname !== "/rest/v1/rpc/inbound_email_route_to_support_hub") {
      throw new Error(`Unexpected request ${pathname}`);
    }

    return Response.json({
      outcome: "routed",
      conversation_id: "conv-inbound-1",
      message_id: "msg-inbound-1",
      created: true,
    });
  });

  const rpcMock = vi.spyOn(workerClient, "rpc");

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
});
