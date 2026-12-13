import { describe, expect, it, vi } from "vitest";

import { mailRpc } from "./mail-gateway-emulation";
import {
  deliverMail,
  requestDigest,
} from "../../../../../packages/api/src/email/gateway";

import type { MailWorld } from "./mail-gateway-emulation";
import type { EmailConsentRecord } from "../../../../../packages/api/src/email/consent";
import type {
  MailAttachment,
  MailContent,
  MailRpcClient,
  MailSender,
  MailSubmission,
  PostedReceiptFacts,
} from "../../../../../packages/api/src/email/gateway";

const TENANT_ID = "tenant-claimed";
const GIFT_ID = "gift-claimed";
const KEY = `donation-receipt/${TENANT_ID}/${GIFT_ID}`;
const REQUESTED_AT = "2026-05-01T12:00:00.000Z";
const END_OF_MILLISECOND = "2026-05-01T12:00:00.000999Z";
const REISSUE_AMOUNT = 12_000;

const ALLOWED: EmailConsentRecord = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: true, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional",
  rule_version: "test",
};

const sender: MailSender = {
  apiKey: "re_test_key",
  fromEmail: "from@example.test",
  fromName: "Mission",
  replyToEmail: null,
};

const attachment: MailAttachment = {
  filename: "receipt-88-v2.pdf",
  contentType: "application/pdf",
  content: new Uint8Array([37, 80, 68, 70]),
};

const facts: PostedReceiptFacts = {
  factsId: "facts",
  factsVersion: 2,
  receiptNumber: 88,
  donorName: "Ada Posted Legal Name",
  amountCents: REISSUE_AMOUNT,
  currency: "usd",
  giftDate: "2026-05-01",
};

function preCutoverText(stamp: string | undefined, amount?: number) {
  return `pre-cutover ${stamp ?? "none"} ${amount ?? "staged"}`;
}

function submissionWith(calls: string[]): MailSubmission {
  return {
    tenantId: TENANT_ID,
    purpose: "receipt",
    source: { kind: "staged_gift", id: GIFT_ID },
    stagedGiftId: GIFT_ID,
    recipient: {
      kind: "donor",
      id: "donor-claimed",
      email: "ada@example.test",
      name: "Ada Lovelace",
      donorId: "donor-claimed",
    },
    submissionKey: KEY,
    followUp: false,
    metadata: {},
    receiptPayload: async () => ({
      existingKey: KEY,
      loadClaimedAttachment: async () => ({
        attachment,
        facts,
        reissueAmount: REISSUE_AMOUNT,
      }),
    }),
    content: (_time, stamp, posted) => ({
      subject: posted ? "posted" : `legacy ${stamp ?? "none"}`,
      html: "<p>Receipt</p>",
      text: "Receipt",
    }),
    preCutoverContent: (_time, stamp, amount) => {
      calls.push(preCutoverText(stamp, amount));

      return {
        subject: preCutoverText(stamp, amount),
        html: "<p>Receipt</p>",
        text: "Receipt",
      };
    },
  };
}

function deliverOpenedAs(stored: MailContent) {
  const calls: string[] = [];
  const submission = submissionWith(calls);
  const gift = { id: GIFT_ID, tenant_id: TENANT_ID, status: "posted" };

  const world: MailWorld = {
    logs: [
      {
        id: "log-claimed",
        tenant_id: TENANT_ID,
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: GIFT_ID,
        staged_gift_id: GIFT_ID,
        recipient_kind: "donor",
        recipient_id: "donor-claimed",
        idempotency_key: KEY,
        status: "pending",
        requested_at: REQUESTED_AT,
        request_digest: requestDigest(submission, sender, stored),
        metadata: { receipt_attachment_version: 1, address_format: 2 },
      },
    ],
    gift: (tenantId, giftId) =>
      tenantId === TENANT_ID && giftId === GIFT_ID ? gift : undefined,
    now: () => new Date("2026-05-01T12:01:00.000Z"),
  };

  const client: MailRpcClient = {
    rpc: async (name, args) =>
      (await mailRpc(world, name, args)) ?? {
        data: null,
        error: { code: "42883", message: name },
      },
  };

  const sendEmail = vi.fn().mockResolvedValue({
    success: true,
    correlationId: "corr-claimed",
    recipientCount: 1,
    messageId: "message-claimed",
  });

  return {
    calls,
    sendEmail,
    run: () =>
      deliverMail(client, submission, {
        sendEmail,
        readSender: async () => sender,
        evaluateConsent: async () => ALLOWED,
        now: () => new Date("2026-05-01T12:01:00.000Z"),
      }),
  };
}

function preCutoverStored(stamp: string, amount?: number): MailContent {
  return {
    subject: preCutoverText(stamp, amount),
    html: "<p>Receipt</p>",
    text: "Receipt",
    attachments: [attachment],
  };
}

const OPEN_TIME_CALLS = [
  preCutoverText(REQUESTED_AT),
  preCutoverText(END_OF_MILLISECOND),
];

describe("a claimed receipt whose stored digest predates the posted facts", () => {
  it.each([
    [
      "the claim stamp with the reissue amount",
      REQUESTED_AT,
      REISSUE_AMOUNT,
      [preCutoverText(REQUESTED_AT, REISSUE_AMOUNT)],
    ],
    [
      "the claim stamp with the staged amount",
      REQUESTED_AT,
      undefined,
      [
        preCutoverText(REQUESTED_AT, REISSUE_AMOUNT),
        preCutoverText(REQUESTED_AT),
      ],
    ],
    [
      "the end of the millisecond with the reissue amount",
      END_OF_MILLISECOND,
      REISSUE_AMOUNT,
      [
        preCutoverText(REQUESTED_AT, REISSUE_AMOUNT),
        preCutoverText(REQUESTED_AT),
        preCutoverText(END_OF_MILLISECOND, REISSUE_AMOUNT),
      ],
    ],
    [
      "the end of the millisecond with the staged amount",
      END_OF_MILLISECOND,
      undefined,
      [
        preCutoverText(REQUESTED_AT, REISSUE_AMOUNT),
        preCutoverText(REQUESTED_AT),
        preCutoverText(END_OF_MILLISECOND, REISSUE_AMOUNT),
        preCutoverText(END_OF_MILLISECOND),
      ],
    ],
  ] as const)(
    "sends the stored bytes built at %s, trying candidates in order and stopping at the match",
    async (_label, stamp, amount, claimTimeCalls) => {
      const mail = deliverOpenedAs(preCutoverStored(stamp, amount));
      const outcome = await mail.run();
      expect(outcome).toMatchObject({
        recordId: "log-claimed",
        status: "sent",
      });
      expect(mail.sendEmail).toHaveBeenCalledOnce();
      expect(mail.sendEmail.mock.calls[0]?.[1]).toMatchObject({
        subject: preCutoverText(stamp, amount),
        idempotencyKey: KEY,
      });
      expect(mail.calls).toEqual([...OPEN_TIME_CALLS, ...claimTimeCalls]);
    },
  );

  it("settles as a changed request without sending when no candidate matches", async () => {
    const mail = deliverOpenedAs(preCutoverStored("2026-05-01T12:00:00.001Z"));
    const outcome = await mail.run();
    expect(outcome).toMatchObject({
      recordId: "log-claimed",
      status: "unknown",
      errorCode: "request_changed",
      called: false,
    });
    expect(mail.sendEmail).not.toHaveBeenCalled();
    expect(mail.calls).toEqual([
      ...OPEN_TIME_CALLS,
      preCutoverText(REQUESTED_AT, REISSUE_AMOUNT),
      preCutoverText(REQUESTED_AT),
      preCutoverText(END_OF_MILLISECOND, REISSUE_AMOUNT),
      preCutoverText(END_OF_MILLISECOND),
    ]);
  });
});
