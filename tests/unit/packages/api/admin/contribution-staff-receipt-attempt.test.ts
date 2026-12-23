import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  readGiftReceiptAttempt,
  readStaffGiftReceiptAttempt,
} from "../../../../../packages/api/src/giving/receipt-attempt";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  staffGiftReaderResponse,
  staffGiftReaderRows,
} from "../../../../../packages/api/tests/fixtures/staff-gift-readers";
import { strictReadFetch } from "./organization-funds-fixture";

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

function adminOver(rows: ReturnType<typeof delivery>[]) {
  return createFakeSupabaseClient(strictReadFetch({ email_send_logs: rows }));
}

const readerArgs = z.record(z.string(), z.json());

function sessionOver(rows: ReturnType<typeof delivery>[]) {
  const reads: { name: string; args: z.infer<typeof readerArgs> }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const name = postgrestRequestUrl(input).pathname.slice("/rest/v1/".length);

    const args = await parsePostgrestJsonBody(init, readerArgs);

    reads.push({ name, args });

    const found = staffGiftReaderRows(
      name.slice("rpc/".length),
      args,
      { email_send_logs: rows },
      "tenant-1",
    );

    if (!found) {
      throw new Error(`Unexpected read ${name}`);
    }

    return staffGiftReaderResponse(found, init?.headers);
  });

  return Object.assign(client, { reads });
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
  it("asks the gated function only, naming the gift and no organization, and answers its six columns", async () => {
    const session = sessionOver(CHAIN);

    const attempt = await readStaffGiftReceiptAttempt(session, STAGED);

    expect(attempt).toEqual({
      id: "child",
      status: "not_sent",
      purpose: "updated_receipt",
      recipient_id: "donor-1",
      resend_of: "parent",
      error_code: "receipt_delivery_requires_review",
    });
    expect(session.reads).toEqual(
      [undefined, "child"].map((parent) => ({
        name: "rpc/staff_gift_receipt_attempt",
        args: {
          p_staged_gift_id: STAGED,
          ...(parent && { p_parent_id: parent }),
        },
      })),
    );
  });

  it("follows the same resend chain to the same latest delivery as the service-role reader, within the organization and the receipt purposes", async () => {
    const staff = await readStaffGiftReceiptAttempt(sessionOver(CHAIN), STAGED);

    const admin = await readGiftReceiptAttempt(
      adminOver(CHAIN),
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
      STAGED,
    );

    const admin = await readGiftReceiptAttempt(
      adminOver(twoRoots),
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
        STAGED,
      ),
    ).rejects.toThrow("Receipt delivery history contains a cycle.");
  });

  it("answers the one delivery asked for by its id and does not follow the resend chain", async () => {
    const session = sessionOver(CHAIN);

    const attempt = await readStaffGiftReceiptAttempt(
      session,
      STAGED,
      "parent",
    );

    expect(attempt).toMatchObject({ id: "parent", status: "unknown" });
    expect(session.reads.map(({ args }) => args)).toEqual([
      { p_staged_gift_id: STAGED, p_attempt_id: "parent" },
    ]);
  });
});
