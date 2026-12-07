import { describe, expect, it, vi } from "vitest";

import { mailRpc } from "./mail-gateway-emulation";
import {
  deliverMail,
  type MailSubmission,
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
  settled?: Record<string, unknown>,
) {
  const logs: Array<Record<string, unknown>> = [];
  const world = { logs, gift: () => undefined };
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) =>
      name === "mail_delivery_settle_anchored" && settled
        ? { data: settled, error: null }
        : ((await mailRpc(world, name, args)) ?? {
            data: null,
            error: { code: "42883", message: name },
          }),
  };
  const sendEmail = vi.fn().mockResolvedValue(result);
  return {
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

it.each([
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
    expect(await mail.run()).toMatchObject({
      status,
      errorCode,
      errorMessage,
      called: true,
    });
  },
);
it("refuses a Unicode recipient domain at the gateway before opening a delivery", async () => {
  const mail = deliverWith(ended(422), {
    ...submission,
    recipient: { ...submission.recipient, email: "reader@bücher.de" },
  });
  expect(await mail.run()).toMatchObject({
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
