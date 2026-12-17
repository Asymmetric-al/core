import { receiptRequests } from "./receipt-requests";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictReadFetch } from "../admin/organization-funds-fixture";
import { createHash } from "node:crypto";

import { describe, expect, it, onTestFinished, test, vi } from "vitest";

import { receiptMailPayload } from "../../../../../packages/api/src/receipt-files/mail-attachment";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import type { MailSubmission } from "../../../../../packages/api/src/email/gateway";

receiptRequests();

function mailClient(
  read: typeof fetch,
  key: string,
  pdf: Uint8Array<ArrayBuffer>,
) {
  const transport = vi.fn<typeof fetch>(async (input, init) => {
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

  onTestFinished(() => {
    const failures = transport.mock.settledResults.filter(
      (result) => result.type !== "fulfilled",
    );

    if (failures.length) {
      throw new AggregateError(failures, "Unexpected receipt mail transport");
    }
  });

  return createFakeSupabaseClient(transport);
}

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

function buildMailPayloadClient(giftDate: Date | string, currency = "usd") {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const otherTenantId = "22222222-2222-4222-8222-222222222222";
  const pdf = new TextEncoder().encode("%PDF-1.7 stored fixture");
  const foreignPdf = new TextEncoder().encode("%PDF-1.7 foreign fixture");
  const key = `${tenantId}/file-1.pdf`;
  const foreignKey = `${otherTenantId}/file-foreign.pdf`;

  const rows = {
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
        currency,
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
  };

  const { gift_receipt_facts: facts, ...tables } = rows;

  const read = strictReadFetch({
    ...tables,
    gift_receipt_facts: facts.map((row) => ({
      ...row,
      gift_date: row.gift_date instanceof Date ? null : row.gift_date,
    })),
  });

  const client = mailClient(read, key, pdf);

  const queries: {
    table: string;
    columns: string | undefined;
    eq: unknown[];
    order: unknown[];
    limit: unknown[];
  }[] = [];

  if (!(giftDate instanceof Date)) {
    return { client, queries };
  }

  const from = client.from.bind(client);
  vi.spyOn(client, "from").mockImplementation((table) => {
    const query = from(table);

    const select = query.select.bind(query);

    vi.spyOn(query, "select").mockImplementation((...args) => {
      const filters = select<string, unknown>(...args);

      if (
        args[0]?.split(",").some((column) => column.trim() === "gift_date") !==
        true
      ) {
        return filters;
      }

      const equal = vi.spyOn(filters, "eq");
      const order = vi.spyOn(filters, "order");
      const limit = vi.spyOn(filters, "limit");
      queries.push({
        table,
        columns: args[0],
        eq: equal.mock.calls,
        order: order.mock.calls,
        limit: limit.mock.calls,
      });

      vi.spyOn(filters, "maybeSingle").mockResolvedValue({
        get data() {
          return defined(
            facts.find((row) =>
              equal.mock.calls.every(([field, value]) =>
                Object.entries(row).some(
                  ([name, cell]) => name === field && cell === value,
                ),
              ),
            ),
          );
        },
        success: true,
        error: null,
        count: null,
        status: 200,
        statusText: "OK",
      });

      return filters;
    });

    return query;
  });

  return { client, queries };
}

const expectedFactsQuery = [
  {
    table: "gift_receipt_facts",
    columns:
      "id, donor_id, receipt_number, facts_version, fact_reason, donor_legal_name, currency, gift_date, total_amount_cents, lines_snapshot",
    eq: [
      ["tenant_id", "11111111-1111-4111-8111-111111111111"],
      ["posted_gift_id", "posted-1"],
    ],
    order: [["facts_version", { ascending: false }]],
    limit: [[1]],
  },
];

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
      const { client, queries } = buildMailPayloadClient(testCase.value);
      const result = await receiptMailPayload(client, gift, submission);

      expect(queries).toEqual(expectedFactsQuery);
      expect("facts" in result, testCase.label).toBe(true);

      expect(result, testCase.label).toHaveProperty(
        "facts.giftDate",
        testCase.expected,
      );
    }
  });

  it("rejects invalid Date instances as receipt_file_not_ready", async () => {
    const { client, queries } = buildMailPayloadClient(new Date(Number.NaN));
    await expect(
      receiptMailPayload(client, gift, submission),
    ).rejects.toMatchObject({
      status: 409,
      code: "receipt_file_not_ready",
    });
    expect(queries).toEqual(expectedFactsQuery);
  });
});

test("reads the calendar date and amount through the default receipt wire path", async () => {
  const { client } = buildMailPayloadClient("2026-04-17", "cad");
  const result = await receiptMailPayload(client, gift, submission);

  expect(result).toMatchObject({
    facts: {
      giftDate: "2026-04-17",
      amountCents: 2500,
      currency: "cad",
      receiptNumber: 42,
      donorName: "Ada Lovelace",
    },
    attachment: {
      filename: "receipt-42.pdf",
      contentType: "application/pdf",
      content: new TextEncoder().encode("%PDF-1.7 stored fixture"),
    },
  });
});

test("refuses the current receipt when its donor differs from the gift owner", async () => {
  const { client } = buildMailPayloadClient("2026-04-17");
  await expect(
    receiptMailPayload(client, { ...gift, donorId: "donor-2" }, submission),
  ).rejects.toMatchObject({ status: 409, code: "receipt_file_not_ready" });
});

function refundedGiftClient(prior: string | null, headReason = "refund") {
  const tenantId = gift.tenantId;
  const pdf = new TextEncoder().encode("%PDF-1.7 net receipt");
  const key = `${tenantId}/file-2.pdf`;

  const fact = {
    tenant_id: tenantId,
    posted_gift_id: "posted-1",
    donor_id: "donor-1",
    receipt_number: 42,
    donor_legal_name: "Ada Lovelace",
    currency: "usd",
    gift_date: "2026-06-01",
    lines_snapshot: [{ line_number: 1 }],
  };

  const tables = strictReadFetch({
    email_send_logs: [],
    posted_gifts: [
      {
        tenant_id: tenantId,
        id: "posted-1",
        donation_id: "donation-1",
        staged_gift_id: "staged-1",
      },
    ],
    gift_receipt_facts: [
      {
        ...fact,
        id: "facts-1",
        facts_version: 1,
        fact_reason: "initial",
        total_amount_cents: 2500,
      },
      {
        ...fact,
        id: "facts-2",
        facts_version: 2,
        fact_reason: headReason,
        total_amount_cents: 1500,
      },
    ],
    gift_receipt_files: [
      {
        tenant_id: tenantId,
        id: "file-2",
        facts_id: "facts-2",
        status: "ready",
        storage_key: key,
        template_version: 2,
        sha256: createHash("sha256").update(pdf).digest("hex"),
        byte_size: pdf.length,
        prior_delivery_event_id: prior,
        prior_delivery_checked_at: "2026-06-02T00:00:00.000Z",
      },
    ],
  });

  return mailClient(tables, key, pdf);
}

describe("AL-2681 RC1-9: a receipt after money goes back", () => {
  it("attaches the current net version's file instead of answering superseded, and marks it a replacement only with the file's frozen proof of an earlier delivery", async () => {
    const proven = await receiptMailPayload(
      refundedGiftClient("evt-1"),
      gift,
      submission,
    );

    expect(proven).not.toHaveProperty("superseded");
    expect(proven).toMatchObject({
      factsId: "facts-2",
      facts: {
        factsId: "facts-2",
        factsVersion: 2,
        amountCents: 1500,
        replacesPrior: true,
      },
      attachment: { filename: "receipt-42-v2.pdf" },
    });

    const unproven = await receiptMailPayload(
      refundedGiftClient(null),
      gift,
      submission,
    );

    expect(unproven).toMatchObject({
      facts: { factsVersion: 2, replacesPrior: false },
    });
  });

  it("answers superseded for a fresh send when the current version is a void, which owes no receipt", async () => {
    await expect(
      receiptMailPayload(refundedGiftClient("evt-1", "void"), gift, submission),
    ).resolves.toEqual({ superseded: true });
  });
});
