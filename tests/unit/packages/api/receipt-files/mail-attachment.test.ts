import { receiptRequests } from "./receipt-requests";
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, test, vi } from "vitest";

import {
  receiptMailPayload,
  readCurrentReceiptFacts,
} from "../../../../../packages/api/src/receipt-files/mail-attachment";
import { strictReadFetch } from "../admin/organization-funds-fixture";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import type { MailSubmission } from "../../../../../packages/api/src/email/gateway";

class OffsetCalendarDate extends Date {
  private readonly calendarYear: number;
  private readonly calendarMonth: number;
  private readonly calendarDay: number;

  constructor(
    utcIso: string,
    calendarYear: number,
    calendarMonth: number,
    calendarDay: number,
  ) {
    super(utcIso);
    this.calendarYear = calendarYear;
    this.calendarMonth = calendarMonth;
    this.calendarDay = calendarDay;
  }

  override getFullYear(): number {
    return this.calendarYear;
  }

  override getMonth(): number {
    return this.calendarMonth - 1;
  }

  override getDate(): number {
    return this.calendarDay;
  }
}

receiptRequests();

const transport = vi.fn<typeof fetch>();

afterEach(() => {
  const failures = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failures.length) {
    throw new AggregateError(failures, "Unexpected receipt mail transport");
  }
});

function buildMailPayloadClient(giftDate: string) {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const otherTenantId = "22222222-2222-4222-8222-222222222222";
  const pdf = new TextEncoder().encode("%PDF-1.7 stored fixture");
  const foreignPdf = new TextEncoder().encode("%PDF-1.7 foreign fixture");
  const key = `${tenantId}/file-1.pdf`;
  const foreignKey = `${otherTenantId}/file-foreign.pdf`;

  const read = strictReadFetch({
    email_send_logs: [
      {
        tenant_id: otherTenantId,
        id: "log-foreign",
        idempotency_key: "receipt:staged-1",
        staged_gift_id: "staged-1",
        purpose: "receipt",
        status: "sent",
        metadata: {},
      },
    ],
    posted_gifts: [
      {
        tenant_id: otherTenantId,
        id: "posted-foreign",
        donation_id: "donation-1",
        staged_gift_id: "staged-1",
      },
      {
        tenant_id: tenantId,
        id: "posted-1",
        donation_id: "donation-1",
        staged_gift_id: "staged-1",
      },
    ],
    gift_receipt_facts: [
      {
        tenant_id: otherTenantId,
        id: "facts-foreign",
        posted_gift_id: "posted-1",
        donor_id: "donor-foreign",
        receipt_number: 999,
        facts_version: 9,
        fact_reason: "refund",
        donor_legal_name: "Foreign Tenant Donor",
        currency: "eur",
        gift_date: "1999-01-01",
        total_amount_cents: 99_999,
        lines_snapshot: [{ line_number: 1 }],
      },
      {
        tenant_id: tenantId,
        id: "facts-1",
        posted_gift_id: "posted-1",
        donor_id: "donor-1",
        receipt_number: 42,
        facts_version: 1,
        fact_reason: "initial",
        donor_legal_name: "Ada Lovelace",
        currency: "usd",
        gift_date: giftDate,
        total_amount_cents: 2500,
        lines_snapshot: [{ line_number: 1 }],
      },
    ],
    gift_receipt_files: [
      {
        tenant_id: otherTenantId,
        id: "file-foreign",
        facts_id: "facts-1",
        status: "ready",
        storage_key: foreignKey,
        template_version: 1,
        sha256: createHash("sha256").update(foreignPdf).digest("hex"),
        byte_size: foreignPdf.length,
      },
      {
        tenant_id: tenantId,
        id: "file-1",
        facts_id: "facts-1",
        status: "ready",
        storage_key: key,
        template_version: 1,
        sha256: createHash("sha256").update(pdf).digest("hex"),
        byte_size: pdf.length,
      },
    ],
  });

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname, search } = new URL(request.url);

    if (origin !== FAKE_SUPABASE_URL || request.method !== "GET") {
      throw new Error("Unexpected receipt read");
    }

    if (pathname.startsWith("/rest/v1/")) {
      return await read(input, init);
    }

    if (!search && pathname === `/storage/v1/object/info/gift-files/${key}`) {
      return Response.json({ metadata: {} });
    }

    if (!search && pathname === `/storage/v1/object/gift-files/${key}`) {
      return new Response(pdf);
    }

    throw new Error("Unexpected receipt storage read");
  });

  return createFakeSupabaseClient(transport);
}

function pgFacts(giftDate: Date) {
  return async (...args: Parameters<typeof readCurrentReceiptFacts>) => {
    const row = await readCurrentReceiptFacts(...args);

    return row ? { ...row, gift_date: giftDate } : null;
  };
}

const gift = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  id: "staged-1",
  donationId: "donation-1",
  donorId: "donor-1",
};

const submission = {
  tenantId: gift.tenantId,
  purpose: "receipt",
  source: { kind: "staged_gift", id: gift.id },
  stagedGiftId: gift.id,
  recipient: {
    kind: "donor",
    id: gift.donorId,
    email: "donor@example.test",
    name: "Ada Lovelace",
    donorId: gift.donorId,
  },
  submissionKey: "receipt:staged-1",
  followUp: false,
  metadata: {},
  content: () => ({
    subject: "Receipt",
    html: "<p>Receipt</p>",
    text: "Receipt",
  }),
} satisfies MailSubmission;

describe("receiptMailPayload gift_date Date handling", () => {
  it("preserves the calendar date from pg Date instances across UTC, positive, and negative offsets", async () => {
    const cases: { label: string; value: Date; expected: string }[] = [
      {
        label: "local midnight",
        value: new Date(2026, 5, 1),
        expected: "2026-06-01",
      },
      {
        label: "UTC midnight",
        value: new OffsetCalendarDate("2026-06-01T00:00:00.000Z", 2026, 6, 1),
        expected: "2026-06-01",
      },
      {
        label: "UTC+7 local midnight whose UTC date is previous day",
        value: new OffsetCalendarDate("2026-05-31T17:00:00.000Z", 2026, 6, 1),
        expected: "2026-06-01",
      },
      {
        label: "UTC-7 local evening whose UTC date is next day",
        value: new OffsetCalendarDate("2026-01-01T06:30:00.000Z", 2025, 12, 31),
        expected: "2025-12-31",
      },
    ];

    for (const testCase of cases) {
      const result = await receiptMailPayload(
        buildMailPayloadClient("2021-03-04"),
        gift,
        submission,
        pgFacts(testCase.value),
      );

      expect("facts" in result, testCase.label).toBe(true);

      expect(result, testCase.label).toHaveProperty(
        "facts.giftDate",
        testCase.expected,
      );
    }
  });

  it("rejects invalid Date instances as receipt_file_not_ready", async () => {
    await expect(
      receiptMailPayload(
        buildMailPayloadClient("2021-03-04"),
        gift,
        submission,
        pgFacts(new Date(Number.NaN)),
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "receipt_file_not_ready",
    });
  });
});

test("reads the calendar date and amount through the default receipt wire path", async () => {
  const result = await receiptMailPayload(
    buildMailPayloadClient("2026-04-17"),
    gift,
    submission,
  );

  expect(result).toMatchObject({
    facts: {
      giftDate: "2026-04-17",
      amountCents: 2500,
      receiptNumber: 42,
      donorName: "Ada Lovelace",
    },
    attachment: {
      filename: "receipt-42.pdf",
      content: new TextEncoder().encode("%PDF-1.7 stored fixture"),
    },
  });
});
