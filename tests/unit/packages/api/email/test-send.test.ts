import { createHash } from "node:crypto";
import { sendEmail } from "@asym/email";
import {
  mailAdministrator,
  mailRequests,
  resendDelivery,
} from "./mail-requests";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { encryptResendApiKey } from "../../../../../packages/api/src/email/crypto";
import { mailRpc } from "./mail-gateway-emulation";
import { createTestSendHandler } from "../../../../../packages/api/src/email/test-send";

import {
  resendTestSendAnswerSchema,
  resendTestSendRefusalSchema,
} from "../../../../../packages/api/src/email/resend-answers";

import type { Json } from "@asym/database/types";
import type { MailWorld } from "./mail-gateway-emulation";
import type {
  TenantSenderRow,
  TestSendProvider,
} from "../../../../../packages/api/src/email/sender-secrets";

type ConsentState = {
  donor: { do_not_email: boolean; do_not_contact: boolean } | null;
  suppressions: { suppression_type: string }[];
  suppressionsFail: boolean;
};

type TestSenderRow = Partial<
  Omit<TenantSenderRow, "tenant_id" | "domain_authenticated">
>;

type RpcArgs = Record<string, Json>;

const openedRequest = z.object({
  metadata: z.unknown(),
  consent: z.unknown(),
});

const transport = mailRequests();

const delivery = resendDelivery();
const sendEmailMock = vi.fn<TestSendProvider["sendEmail"]>(sendEmail);

const validateResendApiKeyMock =
  vi.fn<TestSendProvider["validateResendApiKey"]>();

const POST = createTestSendHandler({
  readAuth: async () => mailAdministrator(),
  provider: {
    sendEmail: sendEmailMock,
    validateResendApiKey: validateResendApiKeyMock,
  },
});

const isReceivingKeyMock = vi.fn<(args: RpcArgs) => string | null>();

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const testSenderMock =
  vi.fn<(args: RpcArgs) => Promise<TestSenderRow | null>>();

const consentState: ConsentState = {
  donor: null,
  suppressions: [],
  suppressionsFail: false,
};

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "mail-fixture");
});

const rejected: unknown[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

function createPostRequest(body: unknown): NextRequest {
  return new NextRequest("https://example.com/api/email/test-send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: "Bearer fixture",
    },
    body: JSON.stringify(body),
  });
}

const STORED_SENDER = {
  id: "saved-settings",
  is_connected: true,
  default_from_email: null,
  default_from_name: null,
  reply_to_email: null,
  resend_api_key_encrypted: null,
};

async function senderAnswer(name: string, args: RpcArgs) {
  if (name === "mail_receiving_key_known") {
    return { data: isReceivingKeyMock(args), error: null };
  }

  if (name !== "mail_read_test_sender") {
    return null;
  }

  const row = await testSenderMock(args);

  return { data: row ? { ...STORED_SENDER, ...row } : null, error: null };
}

type MailRpc = (
  ...args: Parameters<typeof senderAnswer>
) => ReturnType<typeof mailRpc>;

function rpcNames(rpc: ReturnType<typeof vi.fn<MailRpc>>): string[] {
  return rpc.mock.calls.map(([name]) => name);
}

const accepted = () => Response.json({ id: "msg_1" });

describe("api/email/test-send", () => {
  let logs: MailWorld["logs"];
  let rpc: ReturnType<typeof vi.fn<MailRpc>>;

  beforeEach(() => {
    vi.clearAllMocks();
    isReceivingKeyMock.mockReset().mockReturnValue(null);
    consentState.donor = null;
    consentState.suppressions = [];
    consentState.suppressionsFail = false;
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000001234",
    );
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "mail-encryption-fixture");

    validateResendApiKeyMock.mockResolvedValue({
      valid: true,
      warnings: [],
    });
    logs = [];
    const world = { logs, gift: () => undefined };
    rpc = vi.fn<MailRpc>(async (name, args) => {
      if (name === "record_mail_suppression_audit") {
        const suppressed = logs.find(
          (row) => row.id === args.p_email_send_log_id,
        );

        if (suppressed?.status !== "suppressed") {
          throw new Error("No suppressed send with that id");
        }

        return { data: "00000000-0000-4000-8000-000000000911", error: null };
      }

      const answer =
        (await senderAnswer(name, args)) ?? (await mailRpc(world, name, args));

      return answer ?? { data: null, error: { code: "42883", message: name } };
    });
    transport.mockImplementation(async (input, init) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.origin === "https://api.resend.com") {
          return await delivery.submit(request);
        }

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !== "Bearer mail-fixture"
        ) {
          throw new Error("Unexpected mail transport");
        }

        if (
          request.method === "POST" &&
          url.pathname.startsWith("/rest/v1/rpc/")
        ) {
          const name = url.pathname.slice("/rest/v1/rpc/".length);

          const args = z
            .record(z.string(), z.json())
            .parse(await request.json());

          const answer = await rpc(name, args);

          if (!answer || answer.error?.code === "42883") {
            throw new Error(`Unexpected delivery command ${name}`);
          }

          return Response.json(answer.error ?? answer.data, {
            status: answer.error ? 400 : 200,
          });
        }

        if (
          request.method === "GET" &&
          url.searchParams.get("tenant_id") === "eq.tenant_1"
        ) {
          if (url.pathname === "/rest/v1/donors") {
            return Response.json(
              consentState.donor ? [consentState.donor] : [],
            );
          }

          if (url.pathname === "/rest/v1/email_suppressions") {
            return consentState.suppressionsFail
              ? Response.json({ message: "read failed" }, { status: 400 })
              : Response.json(consentState.suppressions);
          }
        }

        throw new Error(`Unexpected consent read ${url.pathname}`);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    });
  });

  it("opens a delivery record for the asker before the call, with the stored key and sender defaults (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender)", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    delivery.answer.mockImplementationOnce(() => {
      expect(logs).toEqual([expect.objectContaining({ status: "submitting" })]);

      return accepted();
    });

    const response = await POST(
      createPostRequest({
        toEmail: "recipient@example.com",
      }),
    );

    const body = resendTestSendAnswerSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, messageId: "msg_1" });
    expect(rpc).toHaveBeenCalledWith("mail_read_test_sender", {
      p_membership_id: "assignment_1",
      p_actor_user_id: "user_1",
    });
    const key = "test-send/tenant_1/00000000-0000-4000-8000-000000001234";
    expect(sendEmailMock).toHaveBeenCalledWith(
      "re_stored_key",
      expect.objectContaining({
        to: { email: "recipient@example.com" },
        from: { email: "stored-from@example.com", name: "Stored Sender" },
        idempotencyKey: key,
      }),
    );
    expect(logs).toEqual([
      expect.objectContaining({
        purpose: "test_send",
        source_kind: "test_request",
        source_id: "00000000-0000-4000-8000-000000001234",
        recipient_kind: "typed",
        recipient_id: "profile_1",
        idempotency_key: key,
        status: "sent",
      }),
    ]);
  });

  it.each([null, "saved-settings"])(
    "prepares the administrator's request with settings %s before sending",
    async (settingsId) => {
      testSenderMock.mockResolvedValueOnce(
        settingsId ? { id: settingsId } : null,
      );
      delivery.answer.mockImplementationOnce(accepted);

      const response = await POST(
        createPostRequest({
          apiKey: "fixture",
          fromEmail: "from@example.test",
          fromName: "Sender",
          toEmail: "recipient@example.test",
        }),
      );

      expect(rpc).toHaveBeenCalledWith("mail_prepare_test_request", {
        p_expected_tenant_id: "tenant_1",
        p_membership_id: "admin-membership",
        p_settings_id: settingsId,
        p_request_id: "00000000-0000-4000-8000-000000001234",
      });
      expect(response.status).toBe(200);
      const body = resendTestSendAnswerSchema.parse(await response.json());
      expect(body.messageId).toBe("msg_1");
    },
  );

  it("keeps the typed address out of the delivery record (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender)", async () => {
    testSenderMock.mockResolvedValueOnce(null);
    delivery.answer.mockImplementationOnce(accepted);

    await POST(
      createPostRequest({
        apiKey: "re_session_key",
        toEmail: "recipient@example.com",
        fromEmail: "session-from@example.com",
        fromName: "Session Sender",
      }),
    );

    expect(sendEmailMock).toHaveBeenCalledWith(
      "re_session_key",
      expect.objectContaining({
        from: { email: "session-from@example.com", name: "Session Sender" },
      }),
    );

    const open = rpc.mock.calls.find(
      ([name]) => name === "mail_delivery_open_anchored",
    );

    const request = openedRequest.parse(open?.[1]?.p_request);
    expect(JSON.stringify(request.metadata)).not.toContain("@");
    expect(JSON.stringify(request.consent)).not.toContain("@");
    expect(JSON.stringify(logs)).not.toContain("recipient@example.com");
  });

  it("never sends with a key that reads arriving mail", async () => {
    isReceivingKeyMock.mockReturnValue("7d0b4a52-3f0e-4c1c-9d58-0f7a6a3f9c21");

    const response = await POST(
      createPostRequest({
        apiKey: "re_receiving_key",
        toEmail: "recipient@example.com",
        fromEmail: "session-from@example.com",
        fromName: "Session Sender",
      }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.error).toBe(
      "This key is or was saved here for reading arriving mail. Create another key in Resend for sending.",
    );
    expect(isReceivingKeyMock).toHaveBeenCalledExactlyOnceWith({
      p_membership_id: "assignment_1",
      p_actor_user_id: "user_1",
      p_environment: "local",
      p_fingerprint: digest("re_receiving_key"),
    });
    expect(validateResendApiKeyMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(rpcNames(rpc)).toEqual(["mail_receiving_key_known"]);
  });

  it("notes which saved key sent a test, as a digest of its sealed form", async () => {
    const sealed = encryptResendApiKey("re_stored_key");
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: sealed,
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    delivery.answer.mockImplementationOnce(accepted);

    await POST(createPostRequest({ toEmail: "recipient@example.com" }));

    expect(logs).toEqual([
      expect.objectContaining({
        status: "sent",
        metadata: {
          source: "admin_test_send",
          connection_key: digest(sealed),
          address_format: 2,
        },
      }),
    ]);
    expect(isReceivingKeyMock).not.toHaveBeenCalled();
  });

  it("notes no saved key for a test with a typed key", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
    });
    delivery.answer.mockImplementationOnce(accepted);

    await POST(
      createPostRequest({
        apiKey: "re_session_key",
        toEmail: "recipient@example.com",
        fromEmail: "session-from@example.com",
        fromName: "Session Sender",
      }),
    );

    expect(logs).toEqual([
      expect.objectContaining({
        status: "sent",
        metadata: { source: "admin_test_send", address_format: 2 },
      }),
    ]);
  });

  it("refuses an address whose donor asked for no contact: no call, a suppressed record, and the reason for staff", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    consentState.donor = { do_not_email: false, do_not_contact: true };

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body).toMatchObject({
      success: false,
      code: "consent_do_not_contact",
    });
    expect(body.error).toMatch(/opted out of all contact/i);

    const suppressed = rpc.mock.calls.find(
      ([name]) => name === "record_mail_suppression_audit",
    );

    expect(logs[0]?.id).toBeTypeOf("string");
    expect(suppressed?.[1]?.p_email_send_log_id).toBe(logs[0]?.id);
    expect(suppressed?.[1]?.p_details).toMatchObject({
      channel: "email",
      source: "test_send",
      reason: "do_not_contact",
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({
        purpose: "test_send",
        status: "suppressed",
        error_code: "do_not_contact",
      }),
    ]);
  });

  it("an unanswered test send says it may still arrive, and its record stays open with no later call", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    sendEmailMock.mockResolvedValueOnce({
      success: false,
      correlationId: "corr_2",
      recipientCount: 1,
      errors: [{ code: "unknown", message: "Resend request timed out" }],
    });

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(502);
    expect(body).toMatchObject({
      success: false,
      code: "provider_unanswered",
    });
    expect(body.error).toMatch(/may still arrive/i);
    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(logs).toEqual([
      expect.objectContaining({ purpose: "test_send", status: "submitting" }),
    ]);
  });

  it("a delivery record that cannot be opened answers 503 and sends nothing", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    const world = { logs, gift: () => undefined };
    rpc.mockImplementation(
      async (name, args) =>
        (await senderAnswer(name, args)) ??
        (name === "mail_delivery_open_anchored"
          ? {
              data: null,
              error: { code: "57014", message: "statement timeout" },
            }
          : ((await mailRpc(world, name, args)) ?? {
              data: null,
              error: { code: "42883", message: name },
            })),
    );

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body: unknown = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      success: false,
      code: "delivery_records_unavailable",
    });
    expect(JSON.stringify(body)).not.toContain("statement timeout");
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("a consent read that fails answers 503, opens no record and sends nothing", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    consentState.suppressionsFail = true;

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      success: false,
      code: "delivery_records_unavailable",
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("a settle that fails after the provider accepted the test send says the email may still arrive", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    delivery.answer.mockImplementationOnce(accepted);
    const world = { logs, gift: () => undefined };
    rpc.mockImplementation(
      async (name, args) =>
        (await senderAnswer(name, args)) ??
        (name === "mail_delivery_settle_anchored"
          ? { data: null, error: { code: "08006", message: "connection lost" } }
          : await mailRpc(world, name, args)),
    );

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(502);
    expect(body).toMatchObject({ success: false, code: "provider_unanswered" });
    expect(body.error).toMatch(/may still arrive/i);
    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(logs).toEqual([
      expect.objectContaining({ purpose: "test_send", status: "submitting" }),
    ]);
  });

  it("a test send the provider refused shows the provider's reason, with the address taken out", async () => {
    testSenderMock.mockResolvedValueOnce({
      resend_api_key_encrypted: encryptResendApiKey("re_stored_key"),
      default_from_email: "stored-from@example.com",
      default_from_name: "Stored Sender",
    });
    delivery.answer.mockReturnValueOnce(
      Response.json(
        {
          statusCode: 422,
          name: "validation_error",
          message: "Invalid `to` field: recipient@example.com is not valid",
        },
        { status: 422 },
      ),
    );

    const response = await POST(
      createPostRequest({ toEmail: "recipient@example.com" }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      code: "validation_error",
      error: "Invalid `to` field: [address] is not valid",
    });
    expect(logs).toEqual([
      expect.objectContaining({ purpose: "test_send", status: "failed" }),
    ]);
  });

  it("returns 400 when no API key is available (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender)", async () => {
    testSenderMock.mockResolvedValueOnce(null);

    const response = await POST(
      createPostRequest({
        toEmail: "recipient@example.com",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Resend API key is required"),
    );
    expect(rpcNames(rpc)).toEqual(["mail_read_test_sender"]);
  });

  it("blocks test sends when the from address is not on a verified Resend domain (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender; AL-1806: a typed key is first compared with the receiving keys)", async () => {
    testSenderMock.mockResolvedValueOnce(null);
    validateResendApiKeyMock.mockResolvedValueOnce({
      valid: true,
      warnings: [
        {
          code: "DEFAULT_FROM_EMAIL_DOMAIN_NOT_VERIFIED",
          severity: "error",
          message:
            "sender@example.org does not use one of your exact verified Resend domains.",
        },
      ],
    });

    const response = await POST(
      createPostRequest({
        apiKey: "re_session_key",
        toEmail: "recipient@example.com",
        fromEmail: "sender@example.org",
        fromName: "Session Sender",
      }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.code).toBe("default_from_email_domain_not_verified");
    expect(body.error).toContain("exact verified Resend domains");
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(rpcNames(rpc)).toEqual([
      "mail_receiving_key_known",
      "mail_read_test_sender",
    ]);
  });

  it("falls back to a generic validation code for unknown blocking warnings (D-18: AL-2677 WP4b Wave 3: the mail hub reads the sender through mail_read_test_sender)", async () => {
    testSenderMock.mockResolvedValueOnce(null);
    validateResendApiKeyMock.mockResolvedValueOnce({
      valid: true,
      warnings: [
        {
          code: "TEST_BLOCKING_WARNING",
          severity: "error",
          message: "Blocked by a future deliverability rule.",
        },
      ],
    });

    const response = await POST(
      createPostRequest({
        apiKey: "re_session_key",
        toEmail: "recipient@example.com",
        fromEmail: "sender@example.com",
        fromName: "Session Sender",
      }),
    );

    const body = resendTestSendRefusalSchema.parse(await response.json());

    expect(response.status).toBe(422);
    expect(body.code).toBe("domain_not_authenticated");
    expect(body.error).toContain("future deliverability rule");
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});
