import { describe, expect, it } from "vitest";

import {
  readGiftReceiptAttempt,
  readStaffGiftReceiptAttempt,
} from "../../../../../packages/api/src/giving/receipt-attempt";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import type { Tables } from "@asym/database/types";

const STAGED = "30000000-0000-4000-8000-000000000001";

const delivery = (
  id: string,
  overrides: Partial<Tables<"email_send_logs">> = {},
) => ({
  id,
  tenant_id: "tenant-1",
  staged_gift_id: STAGED,
  purpose: "receipt",
  status: "sent",
  recipient_id: "donor-1",
  resend_of: null,
  error_code: null,
  idempotency_key: `key-${id}`,
  source_id: STAGED,
  metadata: { receipt_resend_request_key: `request-${id}` },
  requested_at: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

function sessionOver(rows: ReturnType<typeof delivery>[]) {
  const strict = strictTableClient({ email_send_logs: rows });
  const selects: string[] = [];

  return {
    selects,
    from(table: string) {
      const query = strict.from(table);
      const select = query.select.bind(query);

      query.select = (columns: string) => {
        selects.push(columns);

        return select(columns);
      };

      return query;
    },
  };
}

const CHAIN = [
  delivery("parent", { status: "unknown" }),
  delivery("child", {
    resend_of: "parent",
    purpose: "updated_receipt",
    status: "not_sent",
    error_code: "receipt_delivery_requires_review",
    requested_at: "2026-12-02T00:00:00.000Z",
  }),
  delivery("foreign", {
    tenant_id: "tenant-2",
    requested_at: "2026-12-03T00:00:00.000Z",
  }),
  delivery("auth", {
    purpose: "auth_recovery",
    requested_at: "2026-12-04T00:00:00.000Z",
  }),
];

describe("readStaffGiftReceiptAttempt", () => {
  it("selects the six columns the staff session may read, never the idempotency key or metadata", async () => {
    const session = sessionOver(CHAIN);

    const attempt = await readStaffGiftReceiptAttempt(
      session,
      "tenant-1",
      STAGED,
    );

    expect(attempt).toEqual({
      id: "child",
      status: "not_sent",
      purpose: "updated_receipt",
      recipient_id: "donor-1",
      resend_of: "parent",
      error_code: "receipt_delivery_requires_review",
    });
    expect(new Set(session.selects)).toEqual(
      new Set(["id,status,purpose,recipient_id,resend_of,error_code"]),
    );
  });

  it("follows the same resend chain to the same latest delivery as the service-role reader, within the organization and the receipt purposes", async () => {
    const staff = await readStaffGiftReceiptAttempt(
      sessionOver(CHAIN),
      "tenant-1",
      STAGED,
    );

    const admin = await readGiftReceiptAttempt(
      strictTableClient({ email_send_logs: CHAIN }) as never,
      "tenant-1",
      STAGED,
    );

    expect(staff?.id).toBe(admin?.id);
    expect(staff).toEqual({
      id: admin?.id,
      status: admin?.status,
      purpose: admin?.purpose,
      recipient_id: admin?.recipient_id,
      resend_of: admin?.resend_of,
      error_code: admin?.error_code,
    });
  });

  it("answers null when the gift has no receipt delivery in the organization", async () => {
    await expect(
      readStaffGiftReceiptAttempt(
        sessionOver([delivery("foreign", { tenant_id: "tenant-2" })]),
        "tenant-1",
        STAGED,
      ),
    ).resolves.toBeNull();
  });

  it("picks the newer root delivery when two root deliveries exist for the gift", async () => {
    const twoRoots = [
      delivery("older-root", { requested_at: "2026-12-01T00:00:00.000Z" }),
      delivery("newer-root", { requested_at: "2026-12-05T00:00:00.000Z" }),
      delivery("foreign-newest", {
        tenant_id: "tenant-2",
        requested_at: "2026-12-10T00:00:00.000Z",
      }),
    ];

    const staff = await readStaffGiftReceiptAttempt(
      sessionOver(twoRoots),
      "tenant-1",
      STAGED,
    );

    const admin = await readGiftReceiptAttempt(
      strictTableClient({ email_send_logs: twoRoots }) as never,
      "tenant-1",
      STAGED,
    );

    expect(staff?.id).toBe("newer-root");
    expect(admin?.id).toBe("newer-root");
  });

  it("refuses a delivery history that loops back on itself", async () => {
    await expect(
      readStaffGiftReceiptAttempt(
        sessionOver([
          delivery("a", { resend_of: "b" }),
          delivery("b", {
            resend_of: "a",
            requested_at: "2026-12-02T00:00:00.000Z",
          }),
        ]),
        "tenant-1",
        STAGED,
      ),
    ).rejects.toThrow("Receipt delivery history contains a cycle.");
  });
});
