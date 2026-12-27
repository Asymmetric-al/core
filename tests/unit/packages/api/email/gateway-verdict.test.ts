import type { Json } from "@asym/database/types";
import { describe, expect, it, test, vi } from "vitest";

import { mailRpc } from "./mail-gateway-emulation";
import { deliverMail } from "../../../../../packages/api/src/email/gateway";
import type {
  MailRpcClient,
  MailSubmission,
} from "../../../../../packages/api/src/email/gateway";

import type { EmailConsentRecord } from "../../../../../packages/api/src/email/consent";
import type { EmailSendResult } from "../../../../../packages/email/types";

const TENANT_ID = "tenant-verdict";

const ALLOWED: EmailConsentRecord = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: false, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional",
  rule_version: "test",
};

const submission: MailSubmission = {
  tenantId: TENANT_ID,
  purpose: "approval_notice",
  source: { kind: "correction_request", id: "request-verdict" },
  stagedGiftId: null,
  recipient: {
    kind: "profile",
    id: "profile-verdict",
    email: "approver@example.test",
    name: null,
    donorId: null,
  },
  submissionKey: "approval_notice/request-verdict",
  followUp: false,
  metadata: {},
  content: () => ({
    subject: "Approve",
    html: "<p>Approve</p>",
    text: "Approve",
  }),
};

function deliverWith(
  result: EmailSendResult,
  request = submission,
  settled?: {
    id: string;
    status: string;
    error_code: string | null;
    error_message: string | null;
    current_claim: boolean;
  },
) {
  const logs: Record<string, Json>[] = [];
  const world = { logs, gift: () => undefined };

  const client: MailRpcClient = {
    rpc: async (name, args) =>
      name === "mail_delivery_settle_anchored" && settled
        ? { data: settled, error: null }
        : ((await mailRpc(world, name, args)) ?? {
            data: null,
            error: { code: "42883", message: name },
          }),
  };

  const sendEmail = vi.fn().mockResolvedValue(result);

  return {
    client,
    logs,
    sendEmail,
    run: () =>
      deliverMail(client, request, {
        sendEmail,
        readSender: async () => ({
          apiKey: "re_test_key",
          fromEmail: "from@example.test",
          fromName: "Mission",
          replyToEmail: null,
        }),
        evaluateConsent: async () => ALLOWED,
      }),
  };
}

const ended = (providerStatus: number): EmailSendResult => ({
  success: false,
  correlationId: "corr-verdict",
  recipientCount: 1,
  retryCount: 0,
  unansweredAttempts: 0,
  providerStatus,
  errors: [{ code: "provider_error", message: "Ended." }],
});

test.each([
  ["sent", null, null],
  ["failed", "email.failed", "provider_over_quota"],
])(
  "returns the stored %s answer to an earlier claim",
  async (status, errorCode, errorMessage) => {
    const mail = deliverWith(ended(422), submission, {
      id: "record",
      status,
      error_code: errorCode,
      error_message: errorMessage,
      current_claim: false,
    });

    await expect(mail.run()).resolves.toMatchObject({
      status,
      errorCode,
      errorMessage,
      called: true,
    });
  },
);

test("refuses a Unicode recipient domain at the gateway before opening a delivery", async () => {
  const mail = deliverWith(ended(422), {
    ...submission,
    recipient: { ...submission.recipient, email: "reader@bücher.de" },
  });

  await expect(mail.run()).resolves.toMatchObject({
    status: "not_sent",
    errorCode: "recipient_invalid",
    called: false,
  });
  expect(mail.sendEmail).not.toHaveBeenCalled();
  expect(mail.logs).toHaveLength(0);
});

describe("AL-2681 P3b: a provider 408 is a call with no answer, never a refusal", () => {
  it("a send that ends on a 408 leaves the record open for its take-up, not failed", async () => {
    const mail = deliverWith(ended(408));

    const outcome = await mail.run();

    expect(mail.sendEmail).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ called: true, status: "submitting" });
    expect(mail.logs).toHaveLength(1);
    expect(mail.logs[0]).toMatchObject({ status: "submitting" });
  });

  it("a send that ends on a 422 is still a refusal and fails", async () => {
    const mail = deliverWith(ended(422));

    const outcome = await mail.run();

    expect(outcome).toMatchObject({ called: true, status: "failed" });
    expect(mail.logs[0]).toMatchObject({ status: "failed" });
  });
});

describe("AL-555: each attempt keeps its own consent answer", () => {
  it("keeps the first answer under at_open, never one inside another", async () => {
    const answers: EmailConsentRecord[] = [
      ALLOWED,
      { ...ALLOWED, flags: { ...ALLOWED.flags, do_not_email: true } },
      {
        ...ALLOWED,
        allowed: false,
        reason: "do_not_contact",
        flags: { ...ALLOWED.flags, do_not_contact: true },
      },
    ];

    const mail = deliverWith(ended(422));

    const attempt = (index: number, request: MailSubmission) =>
      deliverMail(mail.client, request, {
        sendEmail: mail.sendEmail,
        readSender: async () => ({
          apiKey: "re_test_key",
          fromEmail: "from@example.test",
          fromName: "Mission",
          replyToEmail: null,
        }),
        evaluateConsent: async () => answers[index] ?? ALLOWED,
      });

    const receipt: MailSubmission = { ...submission, purpose: "receipt" };

    const unreadable: MailSubmission = {
      ...receipt,
      receiptPayload: async () => ({
        existingKey: receipt.submissionKey,
        loadClaimedAttachment: async () => {
          throw new Error("unreadable file");
        },
      }),
    };

    const { rpc } = mail.client;
    vi.spyOn(mail.client, "rpc")
      .mockImplementationOnce(rpc)
      .mockResolvedValueOnce({
        data: null,
        error: { code: "57P01", message: "stopped before the claim" },
      });

    await expect(attempt(0, receipt)).rejects.toMatchObject({ code: "57P01" });
    await expect(attempt(1, unreadable)).rejects.toThrow("unreadable file");
    expect(mail.logs).toMatchObject([
      { status: "pending", consent: { ...answers[1], at_open: answers[0] } },
    ]);

    await expect(attempt(2, unreadable)).resolves.toMatchObject({
      status: "suppressed",
      called: false,
    });
    expect(mail.logs.map((log) => log.consent)).toEqual([
      { ...answers[2], at_open: answers[0] },
    ]);
    expect(mail.sendEmail).not.toHaveBeenCalled();
  });
});

describe("mail delivery opening", () => {
  const open = "mail_delivery_open_anchored";

  const sent: EmailSendResult = {
    success: true,
    messageId: "accepted",
    correlationId: "mail-open",
    recipientCount: 1,
  };

  it("opens the identical submission after a database deadlock and calls the sender once", async () => {
    const mail = deliverWith(sent);

    const rpc = vi.spyOn(mail.client, "rpc").mockResolvedValueOnce({
      data: null,
      error: { code: "40P01", message: "opening deadlocked" },
    });

    await expect(mail.run()).resolves.toMatchObject({
      status: "sent",
      messageId: "accepted",
      called: true,
    });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      open,
      open,
      "mail_delivery_claim_anchored",
      "mail_delivery_settle_anchored",
    ]);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(mail.logs).toHaveLength(1);
    expect(mail.sendEmail).toHaveBeenCalledOnce();
  });

  it.each([
    ["two deadlocks", ["40P01", "40P01"]],
    ["another error on the first open", ["42501"]],
    ["another error on the second open", ["40P01", "42501"]],
  ] as const)(
    "propagates the last opening error after %s",
    async (_case, codes) => {
      const mail = deliverWith(sent);
      const rpc = vi.spyOn(mail.client, "rpc");

      for (const [index, code] of codes.entries()) {
        rpc.mockResolvedValueOnce({
          data: null,
          error: { code, message: `open ${index + 1} failed` },
        });
      }

      await expect(mail.run()).rejects.toMatchObject({
        code: codes.at(-1),
        message: `open ${codes.length} failed`,
      });
      expect(rpc.mock.calls.map(([name]) => name)).toEqual(
        codes.map(() => open),
      );
      expect(mail.logs).toHaveLength(0);
      expect(mail.sendEmail).not.toHaveBeenCalled();
    },
  );
});
