import { readyMailFile } from "../receipt-files/ready-mail-file-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock, readTenantEmailSettingsMock, decryptResendApiKeyMock } =
  vi.hoisted(() => ({
    sendEmailMock: vi.fn(),
    readTenantEmailSettingsMock: vi.fn(),
    decryptResendApiKeyMock: vi.fn(() => "re_decrypted"),
  }));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("../../../../../packages/api/src/email/sender-secrets", () => ({
  readSystemTenantSender: readTenantEmailSettingsMock,
}));

vi.mock("../../../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: decryptResendApiKeyMock,
}));

const { auditMock } = vi.hoisted(() => ({
  auditMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./contribution-receipt-stub", async (orig) => {
  const actual = await orig<typeof StubModule>();

  return {
    ...actual,
    stub: (state: State) => {
      const client = actual.stub(state);

      const rpc = client.rpc.bind(client) as (
        name: string,
        args?: Record<string, unknown>,
      ) => Promise<unknown>;

      return Object.assign(client, {
        rpc: async (name: string, args: Record<string, unknown> = {}) => {
          if (name !== "record_mail_suppression_audit") {
            return await rpc(name, args);
          }

          await auditMock(args);

          return { data: "audit", error: null };
        },
      });
    },
  };
});

import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";
import {
  DONATION_ID,
  freshState,
  stub,
  TABLE_RULES,
  TENANT_ID,
} from "./contribution-receipt-stub";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { applyContributionCorrection } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { sendStagedGiftReceipt } from "../../../../../packages/api/src/giving/receipts";

import type * as StubModule from "./contribution-receipt-stub";
import type { Row, State } from "./contribution-receipt-stub";
import type { ContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/types";

const RECEIPT_KEY = `donation-receipt/${TENANT_ID}/${DONATION_ID}/staged-1`;

function postedReceiptClient(state: State) {
  const original = stub(state);

  const { tables, storage } = readyMailFile({
    tenantId: TENANT_ID,
    donationId: DONATION_ID,
    id: "staged-1",
    donorId: "donor-1",
  });

  return {
    ...original,
    storage,
    from: (table: string) =>
      ["posted_gifts", "gift_receipt_facts", "gift_receipt_files"].includes(
        table,
      )
        ? tables.from(table)
        : original.from(table as never),
  } as unknown as typeof original;
}

const providerDown = {
  success: false,
  providerStatus: 422,
  messageId: null,
  correlationId: "corr-failed",
  recipientCount: 0,
  retryCount: 0,
  errors: [{ code: "provider_down", message: "The provider is down." }],
};

const delivered = {
  success: true,
  messageId: "msg-updated",
  correlationId: "corr-updated",
  recipientCount: 1,
  retryCount: 0,
};

const sentRow = (key: string, metadata: Row = {}): Row => ({
  id: "send-log-1",
  tenant_id: TENANT_ID,
  idempotency_key: key,
  correlation_id: "corr-first",
  status: "sent",
  resend_message_id: "msg-first",
  recipient_count: 1,
  message_type: "transactional",
  requested_at: "2026-05-01T00:00:00.000Z",
  sent_at: "2026-05-01T00:00:01.000Z",
  error_code: null,
  error_message: null,
  retry_count: 0,
  metadata,
  ...(typeof metadata.receiptSnapshotId === "string"
    ? {
        purpose: "updated_receipt",
        source_kind: "receipt_snapshot",
        source_id: metadata.receiptSnapshotId,
      }
    : {
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: "staged-1",
      }),
  staged_gift_id: "staged-1",
  recipient_kind: "donor",
  recipient_id: "donor-1",
  consent: { allowed: true },
  resend_of: null,
  request_digest: "0".repeat(64),
});

async function correctWith(
  state: State,
  options: {
    key: string;
    choice?: "email" | "pdf" | "none";
    actionType?: ContributionActionType;
    amount?: number;
    expectedRevision?: string;
  },
) {
  const choice = options.choice ?? "email";
  const actionType = options.actionType ?? "amount_correction";

  return await applyContributionCorrection({
    supabaseAdmin: stub(state),
    tenantId: TENANT_ID,
    contributionId: DONATION_ID,
    actionType,
    payload: {
      ...(actionType === "amount_correction"
        ? { amount: options.amount ?? 20_000 }
        : { fundId: null }),
      ...(choice === "none" ? {} : { receiptDelivery: { choice } }),
    },
    reason: "data entry error",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    actorCapabilities: ["contributions.manage_receipts"],
    idempotencyKey: options.key,
    expectedRevision: options.expectedRevision,
  });
}

beforeEach(() => {
  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValue(delivered);
  readTenantEmailSettingsMock.mockReset();
  readTenantEmailSettingsMock.mockResolvedValue({
    is_connected: true,
    resend_api_key_encrypted: "enc",
    default_from_email: "receipts@org.example",
    default_from_name: "Org",
    reply_to_email: null,
  });
  decryptResendApiKeyMock.mockReset();
  decryptResendApiKeyMock.mockReturnValue("re_decrypted");
  auditMock.mockClear();
});

describe("retired current corrected receipt delivery", () => {
  it.each(["email", "pdf"] as const)(
    "refuses currentReceipt %s resend requests with 409 and the WP8c boundary message",
    async (choice) => {
      const sendReceipt = vi.fn();
      await expect(
        executeContributionAction({
          tenantId: TENANT_ID,
          actorProfileId: "staff",
          actorPermissions: ["finance:manage_contributions"],
          sourceSurface: "contribution_hub",
          contributionId: DONATION_ID,
          actionType: "resend_receipt",
          reason: "Try legacy snapshot",
          confirmationToken: "confirm",
          payload: {
            stagedGiftId: "staged-1",
            currentReceipt: {
              adjustmentId: "00000000-0000-4000-8000-000000000099",
              choice,
            },
          },
          dependencies: {
            sendReceipt,
            appendAuditEvent: vi.fn().mockResolvedValue("audit"),
            loadContributionDetail: vi.fn().mockResolvedValue({
              id: DONATION_ID,
              stagedGift: { id: "staged-1", status: "posted" },
            }),
          },
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
      });
      expect(sendReceipt).not.toHaveBeenCalled();
      expect(sendEmailMock).not.toHaveBeenCalled();
    },
  );

  it("applies the correction cleanly with WP8c boundary outcome even when no verified sender is configured", async () => {
    const state = freshState(true);
    readTenantEmailSettingsMock.mockResolvedValue(null);
    const answer = await correctWith(state, { key: "applied-without-sender" });
    expect(answer.receiptOutcome).toEqual({
      status: "not_required",
      reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
      snapshotId: null,
      affectedFields: ["amount"],
      requested: null,
      confirmed: null,
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("AL-2681 issue 2857 item 41: the re-send action answers this attempt's own result", () => {
  it("passes a refunded line-based gift to the receipt command for its stored terminal outcome", async () => {
    const sendReceipt = vi
      .fn()
      .mockResolvedValue({ status: "already_sent", sendLogId: "existing" });

    const result = await executeContributionAction({
      tenantId: TENANT_ID,
      actorProfileId: "staff",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: DONATION_ID,
      actionType: "resend_receipt",
      reason: "Review refund",
      confirmationToken: "confirm",
      payload: { stagedGiftId: "staged-1" },
      dependencies: {
        sendReceipt,
        appendAuditEvent: vi.fn().mockResolvedValue("audit"),
        loadContributionDetail: vi.fn().mockResolvedValue({
          id: DONATION_ID,
          isLineBasedGift: true,
          stagedGift: { id: "staged-1", status: "refunded" },
        }),
      },
    });

    expect(result.providerOutcome).toMatchObject({
      status: "already_sent",
      referenceId: "existing",
    });
    expect(sendReceipt).toHaveBeenCalledOnce();
  });

  it("P3 Q1: a re-send on a gift whose record reads sent answers already sent; nothing is called and the record and the gift still read sent", async () => {
    const state = freshState(false);
    state.emailSendLogs = [sentRow(RECEIPT_KEY)];
    state.stagedGift.receipt_send_log_id = "send-log-1";
    sendEmailMock.mockResolvedValueOnce(providerDown);
    const appendAuditEvent = vi.fn().mockResolvedValue("audit-1");

    const result = await executeContributionAction({
      tenantId: TENANT_ID,
      actorProfileId: "profile-1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: DONATION_ID,
      actionType: "resend_receipt",
      reason: "The donor asked for the receipt again",
      confirmationToken: "confirm",
      payload: { stagedGiftId: "staged-1" },
      dependencies: {
        sendReceipt: ({ tenantId, stagedGiftId }) =>
          sendStagedGiftReceipt({
            supabaseAdmin: stub(state),
            tenantId,
            stagedGiftId,
          }),
        appendAuditEvent,
        loadContributionDetail: vi.fn().mockResolvedValue({
          id: DONATION_ID,
          stagedGift: { id: "staged-1" },
        }),
      },
    });

    expect(result.providerOutcome).toMatchObject({
      status: "already_sent",
      referenceId: "send-log-1",
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(appendAuditEvent).toHaveBeenCalledOnce();
    expect(appendAuditEvent.mock.calls[0]![0]).toMatchObject({
      providerOutcome: { status: "already_sent" },
      downstreamEffects: { receiptStatus: "already_sent" },
    });
    expect(state.emailSendLogs).toEqual([sentRow(RECEIPT_KEY)]);
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "send-log-1",
    });
  });

  it("P3 Q1: a re-send on a gift whose earlier attempt failed opens its own record with its own key, answers sent, and the gift reads sent (guard)", async () => {
    const state = freshState(false);
    state.emailSendLogs = [
      { ...sentRow(RECEIPT_KEY), status: "failed", sent_at: null },
    ];
    state.stagedGift.receipt_status = "failed";

    const answer = await sendStagedGiftReceipt({
      supabaseAdmin: postedReceiptClient(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });

    expect(answer).toEqual({ sendLogId: "mail-2", status: "sent" });
    expect(state.emailSendLogs.map((row) => row.status)).toEqual([
      "failed",
      "sent",
    ]);
    expect(state.emailSendLogs[1]).toMatchObject({
      resend_of: "send-log-1",
      idempotency_key: `${RECEIPT_KEY}/after/send-log-1`,
    });
    expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
      idempotencyKey: `${RECEIPT_KEY}/after/send-log-1`,
    });
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "mail-2",
    });
  });
});

describe("AL-2681 issue 2857 item 44: action type conflict and send log immutability guards", () => {
  it("a fund correction's key used for a designation correction with the same fund: refused 409 on the action type alone", async () => {
    const state = freshState(true);
    await correctWith(state, {
      key: "key-44-type",
      actionType: "fund_correction",
      choice: "pdf",
    });
    await expect(
      correctWith(state, {
        key: "key-44-type",
        actionType: "designation_correction",
        choice: "pdf",
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/already used for a different correction/),
    });
  });

  it("the send log's update after a failed attempt does not touch a row that reads sent", async () => {
    const state = freshState(false);
    state.emailSendLogs = [sentRow(RECEIPT_KEY)];
    sendEmailMock.mockResolvedValueOnce(providerDown);
    await sendStagedGiftReceipt({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });
    expect(state.emailSendLogs).toEqual([sentRow(RECEIPT_KEY)]);
  });
});

describe("AL-2681 issue 2857 item 45: stub constraint parity", () => {
  it("the stub refuses a NULL in a NOT NULL column and a second row of a unique key, as the tables do", async () => {
    const client = stub(freshState(false)) as unknown as {
      from: (table: string) => {
        insert: (row: Row) => PromiseLike<{ error: { code?: string } | null }>;
        update: (row: Row) => {
          eq: (
            c: string,
            v: unknown,
          ) => PromiseLike<{
            error: { code?: string } | null;
          }>;
        };
      };
    };

    const row = { ...sentRow("key-45-stub"), id: undefined };
    expect((await client.from("email_send_logs").insert(row)).error).toBeNull();
    expect(
      (await client.from("email_send_logs").insert(row)).error,
    ).toMatchObject({ code: "23505" });

    for (const column of TABLE_RULES.email_send_logs!.required) {
      expect(
        (
          await client
            .from("email_send_logs")
            .insert({ ...row, idempotency_key: `k-${column}`, [column]: null })
        ).error,
        column,
      ).toMatchObject({ code: "23502" });
    }

    expect(
      (
        await client
          .from("staged_gifts")
          .update({ receipt_status: null })
          .eq("id", "staged-1")
      ).error,
    ).toMatchObject({ code: "23502" });
  });
});

const STORED: Record<string, (state: State) => Row[]> = {
  email_send_logs: (state) => state.emailSendLogs,
  contribution_receipt_snapshots: (state) => state.snapshots,
  contribution_adjustments: (state) => state.adjustments,
};

function filled(table: string, key: string[], value: string): Row {
  const rules = TABLE_RULES[table]!;
  const row: Row = {};

  for (const column of new Set([...rules.required, ...rules.notNull])) {
    if (column === "id" || column === "created_at") {
      continue;
    }

    row[column] = ["metadata", "content", "effective_values"].includes(column)
      ? {}
      : ["recipient_count", "retry_count"].includes(column)
        ? 0
        : `${column}-x`;
  }

  for (const column of key) {
    row[column] = `${column}-${value}`;
  }

  for (const other of rules.unique) {
    const last = other[other.length - 1]!;

    if (!key.includes(last) && other.every((column) => row[column] != null)) {
      row[last] = `${last}-${value}`;
    }
  }

  return row;
}

describe("AL-2681 A2 fix round Z6: the stub refuses what the tables refuse, from TABLE_RULES", () => {
  const cases = Object.entries(TABLE_RULES)
    .filter(([table]) => table in STORED)
    .flatMap(([table, rules]) =>
      rules.unique.map((key) => [table, key] as [string, string[]]),
    );

  it.each(cases)(
    "%s: a second row of the unique key %j is refused 23505, by insert and by update",
    async (table, key) => {
      const state = freshState(false);
      const db = stub(state);

      const first = await db
        .from(table)
        .insert(filled(table, key, "a"))
        .select("id")
        .single();

      expect(first.error).toBeNull();

      const twin = await db
        .from(table)
        .insert(filled(table, key, "a"))
        .select("id")
        .single();

      expect(twin.error?.code).toBe("23505");

      const other = await db
        .from(table)
        .insert(filled(table, key, "b"))
        .select("id")
        .single();

      expect(other.error).toBeNull();

      const moved = await db
        .from(table)
        .update(
          Object.fromEntries(key.map((column) => [column, `${column}-a`])),
        )
        .eq(key[0]!, `${key[0]}-b`);

      expect(moved.error?.code).toBe("23505");
      expect(STORED[table]!(state)).toHaveLength(2);
    },
  );

  it.each(cases)(
    "%s (item 47, D-18, AL-2671: select both rows independently of the send log's new key): one update that gives two rows the same unique key %j is refused 23505 and changes neither",
    async (table, key) => {
      const state = freshState(false);
      const db = stub(state);

      for (const value of ["a", "b"]) {
        expect(
          (await db.from(table).insert(filled(table, key, value))).error,
        ).toBeNull();
      }

      const rules = TABLE_RULES[table]!;

      const shared = rules.required.find((column) =>
        rules.unique.every((unique) => !unique.includes(column)),
      )!;

      const both = await db
        .from(table)
        .update(
          Object.fromEntries(key.map((column) => [column, `${column}-c`])),
        )
        .eq(shared, `${shared}-x`);

      expect(both.error?.code).toBe("23505");
      expect(
        STORED[table]!(state).map((row) => row[key[key.length - 1]!]),
      ).toEqual([`${key[key.length - 1]}-a`, `${key[key.length - 1]}-b`]);
    },
  );

  it("a send-log row inserted without a status takes the column's default, pending", async () => {
    const state = freshState(false);

    const row = filled(
      "email_send_logs",
      ["tenant_id", "idempotency_key"],
      "a",
    );

    delete row.status;

    const inserted = await stub(state)
      .from("email_send_logs")
      .insert(row)
      .select("id, status")
      .single();

    expect(inserted.error).toBeNull();
    expect(inserted.data).toMatchObject({ status: "pending" });
    expect(state.emailSendLogs[0]).toMatchObject({ status: "pending" });
  });

  it("a staged-gift update whose filters match no row changes nothing", async () => {
    const state = freshState(false);

    const result = await stub(state)
      .from("staged_gifts")
      .update({ receipt_status: "failed" })
      .eq("id", "staged-1")
      .neq("receipt_status", "sent");

    expect(result.error).toBeNull();
    expect(state.stagedGift.receipt_status).toBe("sent");
  });
});

describe("AL-2681 A2 fix round Z1: a row that reads bounced or complained is as final as one that reads sent", () => {
  it("a re-send the consent gate refuses on a gift whose record reads complained: no record is opened, the record keeps the complaint, the gift reads sent with it, and the answer is bounced (AL-2681 P3 Q1, Q5)", async () => {
    const state = freshState(false);
    state.emailSendLogs = [
      {
        ...sentRow(RECEIPT_KEY),
        status: "complained",
        error_code: "email.complained",
      },
    ];
    state.stagedGift.receipt_status = "failed";
    state.suppressionTypes = ["spam"];

    const answer = await sendStagedGiftReceipt({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });

    expect(answer).toEqual({ sendLogId: "send-log-1", status: "bounced" });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(state.emailSendLogs).toEqual([
      {
        ...sentRow(RECEIPT_KEY),
        status: "complained",
        error_code: "email.complained",
      },
    ]);
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "send-log-1",
    });
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("a re-send of the original receipt on a record that reads bounced: nothing is called, the record keeps the bounce and the provider's id, the gift reads sent with it, and the answer is bounced (AL-2681 P3 Q1, Q5)", async () => {
    const state = freshState(false);
    state.emailSendLogs = [
      {
        ...sentRow(RECEIPT_KEY),
        status: "bounced",
        error_code: "email.bounced",
      },
    ];
    state.stagedGift.receipt_status = "failed";
    sendEmailMock.mockResolvedValueOnce(providerDown);

    const answer = await sendStagedGiftReceipt({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });

    expect(answer).toEqual({ sendLogId: "send-log-1", status: "bounced" });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(state.emailSendLogs).toEqual([
      {
        ...sentRow(RECEIPT_KEY),
        status: "bounced",
        error_code: "email.bounced",
      },
    ]);
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "send-log-1",
    });
  });
});

describe("AL-2681 A2 fix round Z4: a failed attempt's answer names no other attempt's log row", () => {
  it("a re-send the provider refuses after an earlier failed attempt: the action's reference is this attempt's own record, never the earlier attempt's (AL-2681 P3 Q1)", async () => {
    const state = freshState(false);
    state.emailSendLogs = [
      { ...sentRow(RECEIPT_KEY), status: "failed", sent_at: null },
    ];
    state.stagedGift.receipt_status = "failed";
    state.stagedGift.receipt_send_log_id = "send-log-1";
    sendEmailMock.mockResolvedValueOnce(providerDown);
    const appendAuditEvent = vi.fn().mockResolvedValue("audit-1");

    const result = await executeContributionAction({
      tenantId: TENANT_ID,
      actorProfileId: "profile-1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: DONATION_ID,
      actionType: "resend_receipt",
      reason: "The donor asked for the receipt again",
      confirmationToken: "confirm",
      payload: { stagedGiftId: "staged-1" },
      dependencies: {
        sendReceipt: ({ tenantId, stagedGiftId }) =>
          sendStagedGiftReceipt({
            supabaseAdmin: postedReceiptClient(state),
            tenantId,
            stagedGiftId,
          }),
        appendAuditEvent,
        loadContributionDetail: vi.fn().mockResolvedValue({
          id: DONATION_ID,
          stagedGift: { id: "staged-1" },
        }),
      },
    });

    expect(result.providerOutcome).toMatchObject({
      status: "failed",
      referenceId: "mail-2",
    });
    expect(appendAuditEvent.mock.calls[0]![0]).toMatchObject({
      providerOutcome: { status: "failed", referenceId: "mail-2" },
    });
    expect(state.emailSendLogs.map((row) => row.status)).toEqual([
      "failed",
      "failed",
    ]);
    expect(state.stagedGift).toMatchObject({
      receipt_status: "failed",
      receipt_send_log_id: "mail-2",
    });
  });
});

describe("AL-2681 A2 fix round Z5: where the row reads sent, the gift reads sent before anything is returned", () => {
  it("a re-send the consent gate would refuse, whose record already reads sent, on a gift a half-finished write left failed: the gift reads sent with the record, nothing is opened or called, and the answer is already sent (AL-2681 P3 Q1)", async () => {
    const state = freshState(false);
    state.emailSendLogs = [sentRow(RECEIPT_KEY)];
    state.stagedGift.receipt_status = "failed";
    state.stagedGift.receipt_send_log_id = null;
    state.suppressionTypes = ["bounce"];

    const answer = await sendStagedGiftReceipt({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });

    expect(answer).toEqual({ sendLogId: "send-log-1", status: "already_sent" });
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "send-log-1",
    });
    expect(state.emailSendLogs).toEqual([sentRow(RECEIPT_KEY)]);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });
});
