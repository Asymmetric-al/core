import { readyMailFile } from "./receipt-files/ready-mail-file-fixture";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import {
  defaultMailDependencies,
  deliverMail,
  mailClient,
  requestDigest,
} from "../../../../packages/api/src/email/gateway";
import { mailRpc } from "./email/mail-gateway-emulation";
import type { MailWorld } from "./email/mail-gateway-emulation";
import {
  prepareStagedGiftReceipt,
  rebuildStagedGiftReceipt,
  reviewReceiptResend,
  sendStagedGiftReceipt,
} from "../../../../packages/api/src/giving/receipts";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

const {
  sendEmailMock,
  suppressionAuditMock,
  loadStagedGiftByIdMock,
  readTenantEmailSettingsMock,
  decryptResendApiKeyMock,
} = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
  suppressionAuditMock: vi.fn(),
  loadStagedGiftByIdMock: vi.fn(),
  readTenantEmailSettingsMock: vi.fn(),
  decryptResendApiKeyMock: vi.fn(() => "re_decrypted"),
}));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("../../../../packages/api/src/giving/staged-gifts", () => ({
  loadStagedGiftById: loadStagedGiftByIdMock,
}));

vi.mock("../../../../packages/api/src/email/sender-secrets", () => ({
  readSystemTenantSender: readTenantEmailSettingsMock,
}));

vi.mock("../../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: decryptResendApiKeyMock,
}));

const gift = {
  id: "staged-gift-1",
  tenantId: "tenant-1",
  donationId: "donation-1",
  donorId: "donor-1",
  amount: 2500,
  currency: "usd",
};

const connectedSettings = {
  is_connected: true,
  resend_api_key_encrypted: "enc",
  default_from_email: "receipts@org.example",
  default_from_name: "Org",
  reply_to_email: null,
};

type TableRow = Record<string, Json>;

const sentMessage = z.object({
  subject: z.string(),
  text: z.string(),
  html: z.string(),
});

const cleanDonor = {
  tenant_id: "tenant-1",
  id: "donor-1",
  profile_id: null,
  name: "Ada Lovelace",
  email: "ada@example.com",
  do_not_email: false,
  do_not_contact: false,
};

/**
 * Chainable Supabase admin mock. The real consent gate runs against it (we do
 * not mock the consent module — path-based module mocks are unreliable in the
 * full suite). `donors` serves both the receipt identity lookup (`.single()`)
 * and the gate's consent lookup (`.limit().maybeSingle()`) from one row.
 */
function buildAdmin(options?: {
  resendAuthorized?: unknown;
  corrections?: TableRow[];
  adjustments?: TableRow[];
  donor?: typeof cleanDonor | null;
  suppressions?: { suppression_type: string }[];
  giftReceiptFacts?: TableRow[];
}) {
  const donor = options?.donor === undefined ? cleanDonor : options.donor;
  const suppressions = options?.suppressions ?? [];

  const settle = <Result>(result: Result) => {
    const settled = Promise.resolve(result);

    return Object.assign(Promise.resolve(result), {
      maybeSingle: vi.fn(() => settled),
    });
  };

  const logs: MailWorld["logs"] = [];

  const giftRow = {
    tenant_id: "tenant-1",
    id: "staged-gift-1",
    receipt_status: "pending",
    receipt_send_log_id: null,
  };

  const world = {
    logs,
    gift: (tenantId: unknown, giftId: unknown) =>
      tenantId === giftRow.tenant_id && giftId === giftRow.id
        ? giftRow
        : undefined,
  };

  const rpc = vi.fn(async (name: string, args: Record<string, Json>) => {
    if (name === "receipt_resend_authorized") {
      return { data: options?.resendAuthorized, error: null };
    }

    if (name === "record_mail_suppression_audit") {
      suppressionAuditMock(args);

      return { data: "audit-1", error: null };
    }

    const answer = await mailRpc(world, name, args);

    return answer ?? { data: null, error: { code: "42883", message: name } };
  });

  const { tables: receiptTables, storage: files } = readyMailFile(gift, logs);

  type StoredFile = ReturnType<typeof files.from>;

  type FileInfo =
    | Awaited<ReturnType<StoredFile["info"]>>
    | { data: null; error: { statusCode: string } };

  const storage: {
    from: (bucket: string) => {
      download: StoredFile["download"];
      info: (object: string) => Promise<FileInfo>;
    };
  } = files;

  const from = vi.fn((table: string) => {
    if (table === "donors") {
      const filters = new Map<string, string>();

      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn((column: string, value: string) => {
          filters.set(column, value);

          return chain;
        }),
        single: vi.fn(() =>
          Promise.resolve({
            data:
              donor &&
              filters.has("tenant_id") &&
              filters.get("tenant_id") !== donor.tenant_id
                ? null
                : donor,
            error: null,
          }),
        ),
        limit: vi.fn(() => settle({ data: donor, error: null })),
      };

      return chain;
    }

    if (table === "email_suppressions") {
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        ilike: vi.fn(() => chain),
        limit: vi.fn(() => settle({ data: suppressions, error: null })),
      };

      return chain;
    }

    if (table === "contribution_adjustments") {
      if (options?.corrections !== undefined) {
        return strictTableClient({
          contribution_adjustments: options.corrections,
        }).from(table);
      }

      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        order: vi.fn(() =>
          settle({ data: options?.adjustments ?? [], error: null }),
        ),
      };

      return chain;
    }

    if (
      table === "gift_receipt_facts" &&
      options?.giftReceiptFacts !== undefined
    ) {
      return strictTableClient({
        gift_receipt_facts: options.giftReceiptFacts,
      }).from(table);
    }

    return receiptTables.from(table);
  });

  return {
    client: { from, rpc, storage } as never,
    storage,
    logs,
    gift: giftRow,
  };
}

describe("reviewReceiptResend", () => {
  function review(resendAuthorized: unknown) {
    return reviewReceiptResend({
      supabaseAdmin: buildAdmin({ resendAuthorized }).client,
      tenantId: gift.tenantId,
      stagedGiftId: gift.id,
      donorId: gift.donorId,
      resendOf: "delivery",
      expectedSource: { purpose: "receipt", id: gift.id },
      latest: {
        id: "delivery",
        status: "unknown",
        recipient_id: gift.donorId,
        purpose: "receipt",
        source_id: gift.id,
        idempotency_key: "original",
        resend_of: null,
        error_code: null,
        metadata: {},
      },
    });
  }

  it.each(
    [false, null, "false", "true", 1, {}, ["true"]].map((value) => ({ value })),
  )("keeps delivery unresolved for %j", async ({ value }) => {
    await expect(review(value)).rejects.toThrow("Delivery is unresolved");
  });

  it("accepts a literal authorization for the unresolved delivery", async () => {
    await expect(review(true)).resolves.toMatchObject({
      reconciled: true,
      inProgress: false,
    });
  });
});

describe("sendStagedGiftReceipt consent gate", () => {
  beforeEach(() => {
    sendEmailMock.mockReset();
    suppressionAuditMock.mockReset();
    loadStagedGiftByIdMock.mockReset();
    readTenantEmailSettingsMock.mockReset();
    decryptResendApiKeyMock.mockReset();
    decryptResendApiKeyMock.mockReturnValue("re_decrypted");
  });

  it("does not address a receipt to a donor from another organization", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    const admin = buildAdmin({ donor: { ...cleanDonor, tenant_id: "other" } });
    await expect(
      sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      }),
    ).rejects.toThrow("Receipt donor not found");
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("skips a do_not_contact donor as a transactional message and records an audit event", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);

    const admin = buildAdmin({
      donor: { ...cleanDonor, do_not_contact: true },
    });

    const result = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(admin.logs).toEqual([
      expect.objectContaining({
        id: "mail-1",
        status: "suppressed",
        error_code: "do_not_contact",
        purpose: "receipt",
        staged_gift_id: "staged-gift-1",
        recipient_kind: "donor",
        recipient_id: "donor-1",
      }),
    ]);

    const details: unknown = expect.objectContaining({
      source: "receipt",
      channel: "email",
      reason: "do_not_contact",
      recipientKind: "donor",
      recipientId: "donor-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(suppressionAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        p_email_send_log_id: "mail-1",
        p_details: details,
      }),
    );
    expect(JSON.stringify(suppressionAuditMock.mock.calls)).not.toContain(
      "ada@example.com",
    );
    expect(JSON.stringify(admin.logs)).not.toContain("ada@example.com");
    expect(admin.gift).toMatchObject({
      receipt_status: "suppressed",
      receipt_send_log_id: null,
      last_error_code: "do_not_contact",
    });
    expect(result).toEqual({ sendLogId: "mail-1", status: "suppressed" });
  });

  it("skips the send for a suppressed address and records the suppression type", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);

    const admin = buildAdmin({
      suppressions: [{ suppression_type: "bounce" }],
    });

    const result = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(sendEmailMock).not.toHaveBeenCalled();

    const details: unknown = expect.objectContaining({
      reason: "suppressed",
      suppressionType: "bounce",
    });

    expect(suppressionAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        p_email_send_log_id: "mail-1",
        p_details: details,
      }),
    );
    expect(result).toEqual({ sendLogId: "mail-1", status: "suppressed" });
  });

  it("replays a confirmed delivery without depending on the PDF store", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "recorded",
      correlationId: "recorded",
      recipientCount: 1,
    });
    const admin = buildAdmin();

    const send = () =>
      sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

    expect((await send()).status).toBe("sent");

    const storage = vi.spyOn(admin.storage, "from").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });

    expect((await send()).status).toBe("already_sent");
    expect(storage).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it.each([404, 503] as const)(
    "distinguishes storage metadata error %i from a withdrawn name",
    async (status) => {
      loadStagedGiftByIdMock.mockResolvedValue(gift);
      readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
      const admin = buildAdmin();
      const file = admin.storage.from("gift-files");
      vi.spyOn(admin.storage, "from").mockReturnValue({
        ...file,
        info: async () => ({
          data: null,
          error: { statusCode: String(status) },
        }),
      });

      const send = sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

      const checkRefusal = {
        404: async () => {
          await expect(send).rejects.toMatchObject({
            status: 409,
            code: "receipt_file_not_ready",
          });
        },
        503: async () => {
          await expect(send).rejects.toThrow(/storage metadata/i);
        },
      };

      await checkRefusal[status]();

      expect(sendEmailMock).not.toHaveBeenCalled();
    },
  );

  it("proceeds with a normal send when consent allows it", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-1",
      correlationId: "corr-1",
      recipientCount: 1,
      retryCount: 0,
    });
    const admin = buildAdmin();

    const result = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(sendEmailMock).toHaveBeenCalledWith(
      "re_decrypted",
      expect.objectContaining({
        to: { email: "ada@example.com", name: "Ada Lovelace" },
        idempotencyKey: "donation-receipt/tenant-1/donation-1/staged-gift-1",
        tags: [{ name: "asym_record", value: "1" }],
      }),
    );
    expect(sendEmailMock.mock.calls[0]?.[1]).not.toHaveProperty("customArgs");
    expect(suppressionAuditMock).not.toHaveBeenCalled();
    expect(admin.logs).toEqual([
      expect.objectContaining({
        status: "sent",
        tenant_id: "tenant-1",
        resend_message_id: "msg-1",
      }),
    ]);
    expect(admin.gift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "mail-1",
    });
    expect(result).toEqual({ sendLogId: "mail-1", status: "sent" });
  });

  it("uses the greater correction id for tied receipt amounts", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);

    const row = {
      tenant_id: gift.tenantId,
      donation_id: gift.donationId,
      status: "applied",
      created_at: "2020-06-01T00:00:00.000001Z",
    };

    const admin = buildAdmin({
      corrections: [
        { ...row, id: "b", effective_values: { amountCents: 4200 } },
        { ...row, id: "a", effective_values: { amountCents: 2100 } },
        {
          ...row,
          id: "c",
          tenant_id: "other",
          effective_values: { amountCents: 9900 },
        },
      ],
    });

    const rebuilt = await rebuildStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: gift.tenantId,
      stagedGiftId: gift.id,
    });

    expect(
      rebuilt.submission?.content(new Date("2020-06-02T00:00:00.000Z")).text,
    ).toContain("$42.00");
  });

  it("uses the later correction for the receipt amount when its id sorts first", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);

    const row = {
      tenant_id: gift.tenantId,
      donation_id: gift.donationId,
      status: "applied",
    };

    const admin = buildAdmin({
      corrections: [
        {
          ...row,
          id: "b",
          created_at: "2020-06-01T00:00:00.000001Z",
          effective_values: { amountCents: 2100 },
        },
        {
          ...row,
          id: "a",
          created_at: "2020-06-01T00:00:00.000002Z",
          effective_values: { amountCents: 4200 },
        },
      ],
    });

    const rebuilt = await rebuildStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: gift.tenantId,
      stagedGiftId: gift.id,
    });

    expect(
      rebuilt.submission?.content(new Date("2020-06-02T00:00:00.000Z")).text,
    ).toContain("$42.00");
  });

  it.each([
    ["25.00", "900 microseconds after", "2020-06-01T00:00:00.000900Z"],
    ["42.00", "at", "2020-06-01T00:00:00.000000Z"],
    ["42.00", "100 microseconds before", "2020-05-31T23:59:59.999900Z"],
    ["42.00", "at, written at another offset,", "2020-06-01T07:00:00+07:00"],
    ["25.00", "at an unreadable time, so not known to precede", "not a time"],
  ])(
    "a receipt rebuilt for the instant it was requested reads %s when a correction to 42.00 was recorded %s that instant",
    async (amount, _when, createdAt) => {
      loadStagedGiftByIdMock.mockResolvedValue(gift);

      const admin = buildAdmin({
        corrections: [
          {
            tenant_id: gift.tenantId,
            donation_id: gift.donationId,
            id: "a",
            status: "applied",
            created_at: createdAt,
            effective_values: { amountCents: 4200 },
          },
        ],
      });

      const rebuilt = await rebuildStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

      expect(
        rebuilt.submission?.content(new Date("2020-06-01T00:00:00.000Z"))
          .subject,
      ).toContain(`$${amount}`);
    },
  );

  it("W8-R42 (item 1): a record left pending is decided afresh when it is taken up: a do-not-contact set since makes no call, and the record and the gift read suppressed", async () => {
    loadStagedGiftByIdMock.mockResolvedValue(gift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-2",
      correlationId: "corr-2",
      recipientCount: 1,
    });
    sendEmailMock.mockResolvedValueOnce({
      success: false,
      correlationId: "corr-1",
      recipientCount: 1,
      errors: [{ code: "unknown", message: "Resend request timed out" }],
    });
    const donor = { ...cleanDonor };
    const admin = buildAdmin({ donor });

    const input = {
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    };

    await expect(sendStagedGiftReceipt(input)).resolves.toEqual({
      sendLogId: "mail-1",
      status: "in_progress",
    });
    const log = admin.logs[0];
    assert.isDefined(log);
    log.status = "pending";
    donor.do_not_contact = true;
    suppressionAuditMock.mockClear();

    const result = await sendStagedGiftReceipt(input);

    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(admin.logs).toEqual([
      expect.objectContaining({
        id: "mail-1",
        status: "suppressed",
        error_code: "do_not_contact",
      }),
    ]);
    expect(admin.logs[0]?.consent).toEqual(
      expect.objectContaining({
        allowed: false,
        reason: "do_not_contact",
      }),
    );
    expect(admin.gift).toMatchObject({
      receipt_status: "suppressed",
      receipt_send_log_id: null,
      last_error_code: "do_not_contact",
      last_error_message:
        "Recipient has opted out of all outbound contact (do_not_contact).",
    });

    const details: unknown = expect.objectContaining({
      reason: "do_not_contact",
      recordId: "mail-1",
    });

    expect(suppressionAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        p_email_send_log_id: "mail-1",
        p_details: details,
      }),
    );
    expect(JSON.stringify(admin.logs)).not.toContain("ada@example.com");
    expect(result).toEqual({ sendLogId: "mail-1", status: "suppressed" });
  });

  it("recovers the opened PDF under its own digest when a later adjustment requires no replacement", async () => {
    loadStagedGiftByIdMock.mockResolvedValue({
      ...gift,
      status: "posted",
      intakeFormat: "line_based",
    });
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock
      .mockResolvedValueOnce({
        success: false,
        correlationId: "lost",
        recipientCount: 1,
        errors: [{ code: "unknown", message: "No answer" }],
      })
      .mockResolvedValueOnce({
        success: true,
        messageId: "accepted",
        correlationId: "same",
        recipientCount: 1,
      });
    const adjustments: TableRow[] = [];
    const admin = buildAdmin({ adjustments });

    const send = () =>
      sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

    expect((await send()).status).toBe("in_progress");
    const row = admin.logs[0];
    assert.isDefined(row);
    row.claimed_at = new Date(Date.now() - 11 * 60_000).toISOString();
    adjustments.push({
      status: "applied",
      effective_values: { amountCents: 1800 },
      created_at: new Date(
        Date.parse(String(row.requested_at)) + 100,
      ).toISOString(),
      receipt_decision: "not_due",
    });
    expect((await send()).status).toBe("sent");
    const secondCall = sendEmailMock.mock.calls[1];
    assert.isDefined(secondCall);
    const firstCall = sendEmailMock.mock.calls[0];
    assert.isDefined(firstCall);
    expect(secondCall[1]).toEqual(firstCall[1]);
    expect(admin.logs).toHaveLength(1);
  });

  it("does not send the original PDF for a corrected designation when payment completes again", async () => {
    loadStagedGiftByIdMock.mockResolvedValue({
      ...gift,
      status: "posted",
      intakeFormat: "line_based",
    });
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "wrong-file",
      correlationId: "recorded",
      recipientCount: 1,
    });

    const admin = buildAdmin({
      adjustments: [
        {
          status: "applied",
          effective_values: { fundId: "replacement-fund" },
          created_at: "2026-05-01T00:00:00Z",
        },
        {
          status: "applied",
          effective_values: { paymentStatus: "completed" },
          created_at: "2026-05-02T00:00:00Z",
        },
      ],
    });

    await expect(
      sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      }),
    ).rejects.toMatchObject({ code: "corrected_receipt_file_unavailable" });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("refuses a pending plain-text legacy receipt reservation after an amount correction on sweep take-up and sendStagedGiftReceipt", async () => {
    const legacyGift = { ...gift, amount: 25_000 };
    loadStagedGiftByIdMock.mockResolvedValue(legacyGift);
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "wrong-old-amount",
      correlationId: "corr-wrong",
      recipientCount: 1,
    });
    const adjustments: TableRow[] = [];
    const admin = buildAdmin({ adjustments });

    const beforeCorrection = await rebuildStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: legacyGift.tenantId,
      stagedGiftId: legacyGift.id,
    });

    expect(beforeCorrection.withheld).toBeNull();
    const pendingSubmission = beforeCorrection.submission;
    assert.exists(pendingSubmission);

    const requestedAt = new Date(Date.now() - 12 * 60_000).toISOString();
    const correctedAt = new Date(Date.now() - 11 * 60_000).toISOString();

    const sender = {
      apiKey: "re_decrypted",
      fromEmail: connectedSettings.default_from_email,
      fromName: connectedSettings.default_from_name,
      replyToEmail: connectedSettings.reply_to_email,
    };

    const originalContent = pendingSubmission.content(
      new Date(requestedAt),
      requestedAt,
    );

    expect(originalContent.text).toContain("$250.00");

    admin.logs.push({
      id: "mail-pending-legacy",
      tenant_id: legacyGift.tenantId,
      purpose: "receipt",
      source_kind: "staged_gift",
      source_id: legacyGift.id,
      staged_gift_id: legacyGift.id,
      recipient_kind: "donor",
      recipient_id: cleanDonor.id,
      status: "pending",
      idempotency_key: pendingSubmission.submissionKey,
      resend_of: null,
      requested_at: requestedAt,
      request_digest: requestDigest(pendingSubmission, sender, originalContent),
      metadata: {
        donationId: legacyGift.donationId,
        source: "donation_receipt",
        stagedGiftId: legacyGift.id,
      },
      retry_count: 0,
      claimed_at: null,
      resend_message_id: null,
      created_at: requestedAt,
    });

    adjustments.push({
      status: "applied",
      effective_values: { amountCents: 20_000 },
      created_at: correctedAt,
    });

    const rebuiltAfter = await rebuildStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: legacyGift.tenantId,
      stagedGiftId: legacyGift.id,
    });

    expect(rebuiltAfter.withheld).toBeNull();

    const rebuiltSubmission = rebuiltAfter.submission;
    assert.exists(rebuiltSubmission);

    for (const activeStatus of ["pending", "submitting"] as const) {
      const log1 = admin.logs[0];
      assert.isDefined(log1);
      log1.status = activeStatus;
      const log2 = admin.logs[0];
      assert.isDefined(log2);
      log2.claimed_at =
        activeStatus === "submitting"
          ? new Date(Date.now() - 11 * 60_000).toISOString()
          : null;
      await expect(
        deliverMail(
          mailClient(admin.client),
          {
            ...rebuiltSubmission,
            submissionKey: pendingSubmission.submissionKey,
            followUp: false,
            takeUp: true,
            resendOf: null,
          },
          defaultMailDependencies(admin.client),
        ),
      ).rejects.toMatchObject({
        status: 409,
        code: "corrected_receipt_file_unavailable",
      });

      const log3 = admin.logs[0];
      assert.isDefined(log3);
      log3.status = activeStatus;
      const log4 = admin.logs[0];
      assert.isDefined(log4);
      log4.claimed_at =
        activeStatus === "submitting"
          ? new Date(Date.now() - 11 * 60_000).toISOString()
          : null;
      await expect(
        sendStagedGiftReceipt({
          supabaseAdmin: admin.client,
          tenantId: legacyGift.tenantId,
          stagedGiftId: legacyGift.id,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "corrected_receipt_file_unavailable",
      });
    }

    expect(sendEmailMock).not.toHaveBeenCalled();

    const log5 = admin.logs[0];
    assert.isDefined(log5);
    log5.status = "sent";

    const replayed = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: legacyGift.tenantId,
      stagedGiftId: legacyGift.id,
    });

    expect(replayed).toEqual({
      sendLogId: "mail-pending-legacy",
      status: "already_sent",
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("AL-2681 WP8b PR 2b Addendum 1 A6: sendStagedGiftReceipt refuses unposted line-based gifts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readTenantEmailSettingsMock.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-a6",
      correlationId: "corr-a6",
      recipientCount: 1,
      retryCount: 0,
      errors: [],
    });
  });

  it("refuses with 409 before sending mail when a line-based staged gift is not posted, and sends once posted", async () => {
    loadStagedGiftByIdMock.mockResolvedValueOnce({
      ...gift,
      intakeFormat: "line_based",
      status: "needs_review",
    });
    const admin = buildAdmin();

    const refusal = sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    await expect(refusal).rejects.toMatchObject({ status: 409 });
    await expect(refusal).rejects.toThrow(/approved and posted/i);
    expect(sendEmailMock).not.toHaveBeenCalled();

    loadStagedGiftByIdMock.mockResolvedValueOnce({
      ...gift,
      intakeFormat: "line_based",
      status: "posted",
    });

    const sent = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(sent.status).toBe("sent");
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it("builds new ordinary receipts from posted gift_receipt_facts rather than live donor or gift fields", async () => {
    loadStagedGiftByIdMock.mockResolvedValueOnce({
      ...gift,
      amount: 2500,
      currency: "usd",
      intakeFormat: "line_based",
      status: "posted",
    });

    const admin = buildAdmin({
      donor: { ...cleanDonor, name: "Live Edited Donor Name" },
      giftReceiptFacts: [
        {
          tenant_id: "tenant-other",
          id: "facts-foreign",
          posted_gift_id: "posted",
          donor_id: gift.donorId,
          receipt_number: 999,
          facts_version: 9,
          fact_reason: "refund",
          donor_legal_name: "Foreign Tenant Donor",
          currency: "usd",
          gift_date: "2026-05-01",
          total_amount_cents: 9999,
          lines_snapshot: [{ line_number: 1 }],
        },
        {
          tenant_id: gift.tenantId,
          id: "facts",
          posted_gift_id: "posted",
          donor_id: gift.donorId,
          receipt_number: 77,
          facts_version: 2,
          fact_reason: "initial",
          donor_legal_name: "Ada Posted Legal Name",
          currency: "usd",
          gift_date: "2026-05-01",
          total_amount_cents: 4200,
          lines_snapshot: [{ line_number: 1 }],
        },
      ],
    });

    const sent = await sendStagedGiftReceipt({
      supabaseAdmin: admin.client,
      tenantId: gift.tenantId,
      stagedGiftId: gift.id,
    });

    expect(sent.status).toBe("sent");

    const sentOptions = sentMessage.parse(sendEmailMock.mock.calls[0]?.[1]);

    expect(sentOptions.subject).toBe("Your donation receipt for $42.00");
    expect(sentOptions.text).toContain("Ada Posted Legal Name");
    expect(sentOptions.text).not.toContain("Live Edited Donor Name");
    expect(sentOptions.text).toContain("Receipt #77");
    expect(sentOptions.html).toContain("Ada Posted Legal Name");
  });

  it.each([
    ["usd", 10_000, "$100.00"],
    ["jpy", 10_000, "¥10,000"],
    ["kwd", 10_000, "KWD\u00A010.000"],
  ] as const)(
    "formats posted %s minor units %i in receipt emails using ISO-4217 exponents (%s)",
    async (currency, totalAmountMinorUnits, expected) => {
      loadStagedGiftByIdMock.mockResolvedValueOnce({
        ...gift,
        amount: totalAmountMinorUnits,
        currency,
        intakeFormat: "line_based",
        status: "posted",
      });

      const admin = buildAdmin({
        giftReceiptFacts: [
          {
            tenant_id: gift.tenantId,
            id: "facts",
            posted_gift_id: "posted",
            donor_id: gift.donorId,
            receipt_number: 78,
            facts_version: 1,
            fact_reason: "initial",
            donor_legal_name: "Ada Posted Legal Name",
            currency,
            gift_date: "2026-05-01",
            total_amount_cents: totalAmountMinorUnits,
            lines_snapshot: [{ line_number: 1 }],
          },
        ],
      });

      const sent = await sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

      expect(sent.status).toBe("sent");

      const sentOptions = sentMessage.parse(sendEmailMock.mock.calls[0]?.[1]);

      expect(sentOptions.subject).toBe(`Your donation receipt for ${expected}`);
      expect(sentOptions.html).toContain(`<strong>${expected}</strong>`);
      expect(sentOptions.text).toContain(`your gift of ${expected} on`);
    },
  );

  it("replays a pre-cutover opened ordinary receipt with its exact pre-cutover keyed bytes unchanged", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-01T12:01:00.000Z"));

    try {
      loadStagedGiftByIdMock.mockResolvedValue({
        ...gift,
        amount: 2500,
        currency: "usd",
        intakeFormat: "line_based",
        status: "posted",
      });
      const admin = buildAdmin();
      const requestedAt = "2026-05-01T12:00:00.000Z";
      const idempotencyKey = `donation-receipt/${gift.tenantId}/${gift.donationId}/${gift.id}`;
      const expectedSubject = "Your donation receipt for $25.00";

      const expectedHtml = [
        "<p>Hello Ada Lovelace,</p>",
        "<p>Thank you for your gift of <strong>$25.00</strong> on May 1, 2026.</p>",
        `<p>Donation ID: <code>${gift.donationId}</code></p>`,
      ].join("\n");

      const expectedText = [
        "Hello Ada Lovelace,",
        "Thank you for your gift of $25.00 on May 1, 2026.",
        `Donation ID: ${gift.donationId}`,
      ].join("\n\n");

      const storedPdf = await admin.storage
        .from("gift-files")
        .download(`${gift.tenantId}/file.pdf`);

      assert.exists(storedPdf.data);

      const pdfBytes = new Uint8Array(await storedPdf.data.arrayBuffer());

      const legacyDigest = requestDigest(
        {
          tenantId: gift.tenantId,
          purpose: "receipt",
          source: { kind: "staged_gift", id: gift.id },
          stagedGiftId: gift.id,
          recipient: {
            kind: "donor",
            id: gift.donorId,
            email: cleanDonor.email,
            name: cleanDonor.name,
            donorId: gift.donorId,
          },
          submissionKey: idempotencyKey,
          followUp: true,
          metadata: {},
          content: () => ({
            subject: expectedSubject,
            html: expectedHtml,
            text: expectedText,
          }),
        },
        {
          apiKey: "re_decrypted",
          fromEmail: connectedSettings.default_from_email,
          fromName: connectedSettings.default_from_name,
          replyToEmail: connectedSettings.reply_to_email,
        },
        {
          subject: expectedSubject,
          html: expectedHtml,
          text: expectedText,
          attachments: [
            {
              filename: "receipt-1.pdf",
              contentType: "application/pdf",
              content: pdfBytes,
            },
          ],
        },
      );

      admin.logs.push({
        id: "pre-cutover-1",
        tenant_id: gift.tenantId,
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: gift.id,
        staged_gift_id: gift.id,
        recipient_kind: "donor",
        recipient_id: gift.donorId,
        idempotency_key: idempotencyKey,
        status: "pending",
        requested_at: requestedAt,
        request_digest: legacyDigest,
        metadata: { receipt_attachment_version: 1, address_format: 2 },
      });

      const replayed = await sendStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

      expect(replayed).toEqual({ sendLogId: "pre-cutover-1", status: "sent" });
      expect(sendEmailMock).toHaveBeenCalledOnce();
      expect(sendEmailMock.mock.calls[0]?.[1]).toMatchObject({
        subject: expectedSubject,
        text: expectedText,
        html: expectedHtml,
        idempotencyKey,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays a pre-cutover worker_restricted reissue whose posted amount differs from the staged gift amount", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-01T12:01:00.000Z"));

    try {
      loadStagedGiftByIdMock.mockResolvedValue({
        ...gift,
        amount: 10_000,
        currency: "usd",
        intakeFormat: "line_based",
        status: "posted",
      });

      const admin = buildAdmin({
        giftReceiptFacts: [
          {
            tenant_id: gift.tenantId,
            id: "facts",
            posted_gift_id: "posted",
            donor_id: gift.donorId,
            receipt_number: 88,
            facts_version: 2,
            fact_reason: "worker_restricted",
            donor_legal_name: "Ada Posted Legal Name",
            currency: "usd",
            gift_date: "2026-05-01",
            total_amount_cents: 12_000,
            lines_snapshot: [{ line_number: 1 }],
          },
        ],
      });

      const requestedAt = "2026-05-01T12:00:00.000Z";
      const reissueKey = "receipt-reissue/facts-reissue";
      const expectedSubject = "Your donation receipt for $120.00";

      const expectedHtml = [
        "<p>Hello Ada Lovelace,</p>",
        "<p>Thank you for your gift of <strong>$120.00</strong> on May 1, 2026.</p>",
        `<p>Donation ID: <code>${gift.donationId}</code></p>`,
      ].join("\n");

      const expectedText = [
        "Hello Ada Lovelace,",
        "Thank you for your gift of $120.00 on May 1, 2026.",
        `Donation ID: ${gift.donationId}`,
      ].join("\n\n");

      const storedPdf = await admin.storage
        .from("gift-files")
        .download(`${gift.tenantId}/file.pdf`);

      assert.exists(storedPdf.data);

      const pdfBytes = new Uint8Array(await storedPdf.data.arrayBuffer());

      const legacyDigest = requestDigest(
        {
          tenantId: gift.tenantId,
          purpose: "receipt",
          source: { kind: "staged_gift", id: gift.id },
          stagedGiftId: gift.id,
          recipient: {
            kind: "donor",
            id: gift.donorId,
            email: cleanDonor.email,
            name: cleanDonor.name,
            donorId: gift.donorId,
          },
          submissionKey: reissueKey,
          followUp: false,
          metadata: { restriction_reissue: "facts-reissue" },
          content: () => ({
            subject: expectedSubject,
            html: expectedHtml,
            text: expectedText,
          }),
        },
        {
          apiKey: "re_decrypted",
          fromEmail: connectedSettings.default_from_email,
          fromName: connectedSettings.default_from_name,
          replyToEmail: connectedSettings.reply_to_email,
        },
        {
          subject: expectedSubject,
          html: expectedHtml,
          text: expectedText,
          attachments: [
            {
              filename: "receipt-88-v2.pdf",
              contentType: "application/pdf",
              content: pdfBytes,
            },
          ],
        },
      );

      admin.logs.push({
        id: "pre-cutover-reissue-1",
        tenant_id: gift.tenantId,
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: gift.id,
        staged_gift_id: gift.id,
        recipient_kind: "donor",
        recipient_id: gift.donorId,
        idempotency_key: reissueKey,
        status: "pending",
        requested_at: requestedAt,
        request_digest: legacyDigest,
        metadata: {
          receipt_attachment_version: 1,
          address_format: 2,
          restriction_reissue: "facts-reissue",
        },
      });

      const submission = await prepareStagedGiftReceipt({
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      });

      const outcome = await deliverMail(
        mailClient(admin.client),
        {
          ...submission,
          submissionKey: reissueKey,
          followUp: false,
          metadata: {
            ...submission.metadata,
            restriction_reissue: "facts-reissue",
          },
        },
        defaultMailDependencies(admin.client),
      );

      expect(outcome).toMatchObject({
        recordId: "pre-cutover-reissue-1",
        status: "sent",
      });
      expect(sendEmailMock).toHaveBeenCalledOnce();
      expect(sendEmailMock.mock.calls[0]?.[1]).toMatchObject({
        subject: expectedSubject,
        text: expectedText,
        html: expectedHtml,
        idempotencyKey: reissueKey,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
