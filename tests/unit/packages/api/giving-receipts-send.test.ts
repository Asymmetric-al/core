import { readyMailFile } from "./receipt-files/ready-mail-file-fixture";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import type { MailDependencies } from "../../../../packages/api/src/email/gateway";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-receipt-mail");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "offline-receipt-crypto");
});

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const sendEmailMock = vi.fn<MailDependencies["sendEmail"]>();
const suppressionAuditMock = vi.fn();

const gift = {
  id: "staged-gift-1",
  tenantId: "tenant-1",
  donationId: "donation-1",
  donorId: "donor-1",
  amount: 2500,
  currency: "usd",
};

type ReceiptGift = typeof gift & { status?: string; intakeFormat?: string };

const stagedRead = vi.fn<() => Promise<ReceiptGift>>();

const connectedSettings = {
  id: "sender-1",
  tenant_id: gift.tenantId,
  domain_authenticated: true,
  is_connected: true,
  resend_api_key_encrypted: encryptResendApiKey("re_decrypted"),
  default_from_email: "receipts@org.example",
  default_from_name: "Org",
  reply_to_email: null,
};

const senderRead = vi.fn<() => Promise<typeof connectedSettings | null>>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      if (
        pathname !== "/rest/v1/rpc/mail_read_tenant_sender" ||
        init?.method !== "POST" ||
        new Headers(init.headers).get("apikey") !== "offline-receipt-mail"
      ) {
        throw new Error(`Unexpected sender request ${pathname}`);
      }

      await parsePostgrestJsonBody(
        init,
        z.strictObject({ p_tenant_id: z.literal(gift.tenantId) }),
      );

      return Response.json((await senderRead()) ?? null);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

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

    if (!answer) {
      throw new Error(`Unexpected receipt RPC ${name}`);
    }

    return answer;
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

  const client = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);

      if (pathname.startsWith("/rest/v1/rpc/") && init?.method === "POST") {
        const args = await parsePostgrestJsonBody(
          init,
          z.record(z.string(), z.json()),
        );

        const result = await rpc(pathname.slice(13), args);

        return Response.json(result.error ?? result.data, {
          status: result.error ? 400 : 200,
        });
      }

      if (init?.method !== "GET") {
        throw new Error(`Unexpected receipt write ${pathname}`);
      }

      const key = `${gift.tenantId}/file.pdf`;

      if (pathname === `/storage/v1/object/info/gift-files/${key}`) {
        const { data, error } = await storage.from("gift-files").info(key);

        return error
          ? Response.json(error, { status: Number(error.statusCode) })
          : Response.json(data);
      }

      if (pathname === `/storage/v1/object/gift-files/${key}`) {
        const { data } = await storage.from("gift-files").download(key);

        return new Response(data);
      }

      const table = pathname.slice(9);

      const single =
        new Headers(init.headers).get("accept") ===
        "application/vnd.pgrst.object+json";

      if (
        !pathname.startsWith("/rest/v1/") ||
        searchParams.get("tenant_id") !== `eq.${gift.tenantId}`
      ) {
        throw new Error(`Unexpected receipt read ${pathname}`);
      }

      if (
        table === "staged_gifts" &&
        single &&
        searchParams.get("id") === `eq.${gift.id}`
      ) {
        const row = await stagedRead();

        return Response.json({
          id: row.id,
          tenant_id: row.tenantId,
          donation_id: row.donationId,
          donor_id: row.donorId,
          currency: row.currency,
          amount: row.amount,
          status: row.status,
          intake_format: row.intakeFormat,
        });
      }

      if (
        table === "donors" &&
        searchParams.get("id") === `eq.${gift.donorId}`
      ) {
        const own = donor?.tenant_id === gift.tenantId ? donor : null;

        if (single) {
          return Response.json(own);
        }

        return Response.json(own ? [own] : []);
      }

      if (table === "email_suppressions") {
        return Response.json(suppressions);
      }

      if (table === "contribution_adjustments" && !options?.corrections) {
        return Response.json(options?.adjustments ?? []);
      }

      const overrides = {
        contribution_adjustments: options?.corrections,
        gift_receipt_facts: options?.giftReceiptFacts,
      };

      const rows =
        table === "gift_receipt_facts" || table === "contribution_adjustments"
          ? overrides[table]
          : undefined;

      const query = rows
        ? strictTableClient({ [table]: rows }).from(table)
        : receiptTables.from(table);

      for (const [field, term] of searchParams) {
        if (field === "select") {
          query.select(term);
        } else if (term.startsWith("eq.")) {
          query.eq(field, term.slice(3));
        } else if (term.startsWith("in.(")) {
          query.in(field, term.slice(4, -1).split(","));
        } else if (field === "limit") {
          query.limit(Number(term));
        } else if (field === "order") {
          for (const sort of term.split(",")) {
            const [column, direction] = sort.split(".");
            query.order(z.string().parse(column), {
              ascending: direction !== "desc",
            });
          }
        } else {
          throw new Error(`Unexpected receipt filter ${field}`);
        }
      }

      const { data, error } = single ? await query.single() : await query;

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }),
  );

  const mail = { ...defaultMailDependencies(client), sendEmail: sendEmailMock };

  return {
    client,
    mail,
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
    stagedRead.mockReset();
    senderRead.mockReset();
  });

  it("does not address a receipt to a donor from another organization", async () => {
    stagedRead.mockResolvedValue(gift);
    const admin = buildAdmin({ donor: { ...cleanDonor, tenant_id: "other" } });
    await expect(
      sendStagedGiftReceipt({
        mail: admin.mail,
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      }),
    ).rejects.toThrow("Receipt donor not found");
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("skips a do_not_contact donor as a transactional message and records an audit event", async () => {
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);

    const admin = buildAdmin({
      donor: { ...cleanDonor, do_not_contact: true },
    });

    const result = await sendStagedGiftReceipt({
      mail: admin.mail,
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

  it("AL-3648: skips a do_not_email donor, says why on the gift, and sends once the flag is off", async () => {
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-1",
      correlationId: "corr-1",
      recipientCount: 1,
    });
    const donor = { ...cleanDonor, do_not_email: true };
    const admin = buildAdmin({ donor });

    const input = {
      mail: admin.mail,
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    };

    await expect(sendStagedGiftReceipt(input)).resolves.toEqual({
      sendLogId: "mail-1",
      status: "suppressed",
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(admin.gift).toMatchObject({
      receipt_status: "suppressed",
      last_error_code: "do_not_email",
      last_error_message: "Recipient has opted out of email (do_not_email).",
    });

    const details: unknown = expect.objectContaining({
      reason: "do_not_email",
      recipientId: "donor-1",
    });

    expect(suppressionAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ p_details: details }),
    );
    expect(JSON.stringify(suppressionAuditMock.mock.calls)).not.toContain(
      "ada@example.com",
    );

    donor.do_not_email = false;
    await expect(
      sendStagedGiftReceipt({ ...input, resendOf: "mail-1" }),
    ).resolves.toMatchObject({ status: "sent" });
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it("AL-3648: a newsletter opt-out does not stop a receipt", async () => {
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-1",
      correlationId: "corr-1",
      recipientCount: 1,
    });

    const admin = buildAdmin({
      suppressions: [{ suppression_type: "unsubscribe" }],
    });

    await expect(
      sendStagedGiftReceipt({
        mail: admin.mail,
        supabaseAdmin: admin.client,
        tenantId: "tenant-1",
        stagedGiftId: "staged-gift-1",
      }),
    ).resolves.toMatchObject({ status: "sent" });
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it("skips the send for a suppressed address and records the suppression type", async () => {
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);

    const admin = buildAdmin({
      suppressions: [{ suppression_type: "bounce" }],
    });

    const result = await sendStagedGiftReceipt({
      mail: admin.mail,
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
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "recorded",
      correlationId: "recorded",
      recipientCount: 1,
    });
    const admin = buildAdmin();

    const send = () =>
      sendStagedGiftReceipt({
        mail: admin.mail,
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
      stagedRead.mockResolvedValue(gift);
      senderRead.mockResolvedValue(connectedSettings);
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
        mail: admin.mail,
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
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);
    sendEmailMock.mockResolvedValue({
      success: true,
      messageId: "msg-1",
      correlationId: "corr-1",
      recipientCount: 1,
      retryCount: 0,
    });
    const admin = buildAdmin();

    const result = await sendStagedGiftReceipt({
      mail: admin.mail,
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
    stagedRead.mockResolvedValue(gift);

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
    stagedRead.mockResolvedValue(gift);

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
      stagedRead.mockResolvedValue(gift);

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
    stagedRead.mockResolvedValue(gift);
    senderRead.mockResolvedValue(connectedSettings);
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
      mail: admin.mail,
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
    stagedRead.mockResolvedValue({
      ...gift,
      status: "posted",
      intakeFormat: "line_based",
    });
    senderRead.mockResolvedValue(connectedSettings);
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
        mail: admin.mail,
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
        Date.parse(z.string().parse(row.requested_at)) + 100,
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
    stagedRead.mockResolvedValue({
      ...gift,
      status: "posted",
      intakeFormat: "line_based",
    });
    senderRead.mockResolvedValue(connectedSettings);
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
        mail: admin.mail,
        supabaseAdmin: admin.client,
        tenantId: gift.tenantId,
        stagedGiftId: gift.id,
      }),
    ).rejects.toMatchObject({ code: "corrected_receipt_file_unavailable" });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("refuses a pending plain-text legacy receipt reservation after an amount correction on sweep take-up and sendStagedGiftReceipt", async () => {
    const legacyGift = { ...gift, amount: 25_000 };
    stagedRead.mockResolvedValue(legacyGift);
    senderRead.mockResolvedValue(connectedSettings);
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
          admin.mail,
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
          mail: admin.mail,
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
      mail: admin.mail,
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
    senderRead.mockResolvedValue(connectedSettings);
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
    stagedRead.mockResolvedValueOnce({
      ...gift,
      intakeFormat: "line_based",
      status: "needs_review",
    });
    const admin = buildAdmin();

    const refusal = sendStagedGiftReceipt({
      mail: admin.mail,
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    await expect(refusal).rejects.toMatchObject({ status: 409 });
    await expect(refusal).rejects.toThrow(/approved and posted/i);
    expect(sendEmailMock).not.toHaveBeenCalled();

    stagedRead.mockResolvedValueOnce({
      ...gift,
      intakeFormat: "line_based",
      status: "posted",
    });

    const sent = await sendStagedGiftReceipt({
      mail: admin.mail,
      supabaseAdmin: admin.client,
      tenantId: "tenant-1",
      stagedGiftId: "staged-gift-1",
    });

    expect(sent.status).toBe("sent");
    expect(sendEmailMock).toHaveBeenCalledOnce();
  });

  it("builds new ordinary receipts from posted gift_receipt_facts rather than live donor or gift fields", async () => {
    stagedRead.mockResolvedValueOnce({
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
      mail: admin.mail,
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
      stagedRead.mockResolvedValueOnce({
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
        mail: admin.mail,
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
      stagedRead.mockResolvedValue({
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
        mail: admin.mail,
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
      stagedRead.mockResolvedValue({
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
        admin.mail,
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
