import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readyMailFile } from "../receipt-files/ready-mail-file-fixture";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";
import {
  DONATION_ID,
  QueryBuilder,
  freshState,
  receiptMailRpc,
  stub,
  TABLE_RULES,
  TENANT_ID,
} from "./contribution-receipt-stub";
import type { Row, State } from "./contribution-receipt-stub";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { sendStagedGiftReceipt } from "../../../../../packages/api/src/giving/receipts";
import { buildMailDependencies } from "../../../../../packages/api/src/email/gateway-core";
import type { MailDependencies } from "../../../../../packages/api/src/email/gateway-core";

import { z } from "zod";

const sendEmailMock = vi.fn<MailDependencies["sendEmail"]>();

const auditMock = vi
  .fn<NonNullable<MailDependencies["audit"]>>()
  .mockResolvedValue(undefined);

function receiptInputs(supabaseAdmin: ReturnType<typeof stub>) {
  const dependencies = buildMailDependencies(supabaseAdmin, async () => ({
    apiKey: "re_decrypted",
    fromEmail: "receipts@org.example",
    fromName: "Org",
    replyToEmail: null,
  }));

  return {
    supabaseAdmin,
    mail: { ...dependencies, sendEmail: sendEmailMock, audit: auditMock },
  };
}

const RECEIPT_KEY = `donation-receipt/${TENANT_ID}/${DONATION_ID}/staged-1`;

function postedReceiptClient(state: State) {
  const { tables, storage } = readyMailFile({
    tenantId: TENANT_ID,
    donationId: DONATION_ID,
    id: "staged-1",
    donorId: "donor-1",
  });

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const storagePrefix = "/storage/v1/object/";

    if (pathname.startsWith(storagePrefix)) {
      const path = pathname.slice(storagePrefix.length);
      const info = path.startsWith("info/");

      const [bucket, ...rest] = path
        .replace(/^(info|authenticated)\//, "")
        .split("/");

      const files = storage.from(z.string().parse(bucket));
      const key = rest.join("/");

      if (info) {
        const result = await files.info(key);

        return Response.json(result.data, { status: result.data ? 200 : 404 });
      }

      const result = await files.download(key);

      return new Response(result.data, { status: result.data ? 200 : 404 });
    }

    const name = z.string().parse(pathname.split("/").at(-1));

    if (pathname.includes("/rpc/")) {
      const args = await parsePostgrestJsonBody(
        init,
        z.record(z.string(), z.json()),
      );

      const result = await receiptMailRpc(state, name, args);

      if (!result) {
        throw new Error(`Unexpected receipt command ${name}`);
      }

      return Response.json(result.error ?? result.data, {
        status: result.error ? 400 : 200,
      });
    }

    const columns = z.string().parse(searchParams.get("select"));

    if (
      ["posted_gifts", "gift_receipt_facts", "gift_receipt_files"].includes(
        name,
      )
    ) {
      const query = tables.from(name).select(columns);

      for (const [key, value] of searchParams) {
        if (value.startsWith("eq.")) {
          query.eq(key, value.slice(3));
        }

        if (value.startsWith("in.(")) {
          query.in(key, value.slice(4, -1).split(","));
        }

        if (key === "limit") {
          query.limit(Number(value));
        }

        if (key === "order") {
          const [column, direction] = value.split(".");
          query.order(z.string().parse(column), {
            ascending: direction !== "desc",
          });
        }
      }

      const result = await query;

      return Response.json(result.error ?? result.data, {
        status: result.error ? 400 : 200,
      });
    }

    const query = new QueryBuilder(name, state).select(columns);

    for (const [key, value] of searchParams) {
      if (value.startsWith("eq.")) {
        query.eq(key, value.slice(3));
      }

      if (value.startsWith("neq.")) {
        query.neq(key, value.slice(4));
      }

      if (value.startsWith("in.(")) {
        query.in(key, value.slice(4, -1).split(","));
      }

      if (key === "or") {
        query.or(value.slice(1, -1));
      }
    }

    const { data, error } = await query.result();

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  });
}

const providerDown = {
  success: false,
  providerStatus: 422,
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

const sentRow = (key: string, metadata: Row = {}): Row => {
  const receiptSnapshotId = z.string().safeParse(metadata.receiptSnapshotId);

  return {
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
    ...(receiptSnapshotId.success
      ? {
          purpose: "updated_receipt",
          source_kind: "receipt_snapshot",
          source_id: receiptSnapshotId.data,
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
  };
};

beforeEach(() => {
  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValue(delivered);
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
            ...receiptInputs(stub(state)),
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
    const firstCall = appendAuditEvent.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toMatchObject({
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
      ...receiptInputs(postedReceiptClient(state)),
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
    const firstCall1 = sendEmailMock.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[1]).toMatchObject({
      idempotencyKey: `${RECEIPT_KEY}/after/send-log-1`,
    });
    expect(state.stagedGift).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: "mail-2",
    });
  });
});

describe("AL-2681 issue 2857 item 44: send log immutability guards", () => {
  it("the send log's update after a failed attempt does not touch a row that reads sent", async () => {
    const state = freshState(false);
    state.emailSendLogs = [sentRow(RECEIPT_KEY)];
    sendEmailMock.mockResolvedValueOnce(providerDown);
    await sendStagedGiftReceipt({
      ...receiptInputs(stub(state)),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
    });
    expect(state.emailSendLogs).toEqual([sentRow(RECEIPT_KEY)]);
  });
});

describe("AL-2681 issue 2857 item 45: stub constraint parity", () => {
  it("the stub refuses a NULL in a NOT NULL column and a second row of a unique key, as the tables do", async () => {
    const state = freshState(false);
    const client = { from: (table: string) => new QueryBuilder(table, state) };

    const row = { ...sentRow("key-45-stub"), id: undefined };
    expect(
      (await client.from("email_send_logs").insert(row).result()).error,
    ).toBeNull();
    expect(
      (await client.from("email_send_logs").insert(row).result()).error,
    ).toMatchObject({ code: "23505" });

    const sendLogRules = TABLE_RULES.email_send_logs;
    assert.isDefined(sendLogRules);

    for (const column of sendLogRules.required) {
      expect(
        (
          await client
            .from("email_send_logs")
            .insert({ ...row, idempotency_key: `k-${column}`, [column]: null })
            .result()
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
          .result()
      ).error,
    ).toMatchObject({ code: "23502" });
  });
});

const STORED = new Map<string, (state: State) => Row[]>([
  ["email_send_logs", (state) => state.emailSendLogs],
  ["contribution_receipt_snapshots", (state) => state.snapshots],
  ["contribution_adjustments", (state) => state.adjustments],
]);

function storedRows(table: string, state: State) {
  const read = STORED.get(table);
  assert.isDefined(read, table);

  return read(state);
}

function rulesFor(table: string) {
  const rules = TABLE_RULES[table];
  assert.isDefined(rules, table);

  return rules;
}

function filled(table: string, key: string[], value: string): Row {
  const rules = rulesFor(table);
  const row: Row = {};

  for (const column of new Set([...rules.required, ...rules.notNull])) {
    if (column === "id" || column === "created_at") {
      continue;
    }

    if (["metadata", "content", "effective_values"].includes(column)) {
      row[column] = {};
    } else if (["recipient_count", "retry_count"].includes(column)) {
      row[column] = 0;
    } else {
      row[column] = `${column}-x`;
    }
  }

  for (const column of key) {
    row[column] = `${column}-${value}`;
  }

  for (const other of rules.unique) {
    const last = other.at(-1);
    assert.isDefined(last);

    if (
      !key.includes(last) &&
      other.every((column) => row[column] !== null && row[column] !== undefined)
    ) {
      row[last] = `${last}-${value}`;
    }
  }

  return row;
}

describe("AL-2681 A2 fix round Z6: the stub refuses what the tables refuse, from TABLE_RULES", () => {
  const cases = Object.entries(TABLE_RULES)
    .filter(([table]) => STORED.has(table))
    .flatMap(([table, rules]) =>
      rules.unique.map((key) => [table, key] as [string, string[]]),
    );

  it.each(cases)(
    "%s: a second row of the unique key %j is refused 23505, by insert and by update",
    async (table, key) => {
      const state = freshState(false);
      const db = { from: (name: string) => new QueryBuilder(name, state) };

      const first = await db
        .from(table)
        .insert(filled(table, key, "a"))
        .select("id")
        .single()
        .result();

      expect(first.error).toBeNull();

      const twin = await db
        .from(table)
        .insert(filled(table, key, "a"))
        .select("id")
        .single()
        .result();

      expect(twin.error).toHaveProperty("code", "23505");

      const other = await db
        .from(table)
        .insert(filled(table, key, "b"))
        .select("id")
        .single()
        .result();

      expect(other.error).toBeNull();

      const [firstColumn] = key;
      assert.isDefined(firstColumn);

      const moved = await db
        .from(table)
        .update(
          Object.fromEntries(key.map((column) => [column, `${column}-a`])),
        )
        .eq(firstColumn, `${firstColumn}-b`)
        .result();

      expect(moved.error).toHaveProperty("code", "23505");
      expect(storedRows(table, state)).toHaveLength(2);
    },
  );

  it.each(cases)(
    "%s (item 47, D-18, AL-2671: select both rows independently of the send log's new key): one update that gives two rows the same unique key %j is refused 23505 and changes neither",
    async (table, key) => {
      const state = freshState(false);
      const db = { from: (name: string) => new QueryBuilder(name, state) };

      for (const value of ["a", "b"]) {
        expect(
          (
            await db
              .from(table)
              .insert(filled(table, key, value))
              .result()
          ).error,
        ).toBeNull();
      }

      const rules = rulesFor(table);

      const shared = rules.required.find((column) =>
        rules.unique.every((unique) => !unique.includes(column)),
      );

      assert.isDefined(shared);

      const both = await db
        .from(table)
        .update(
          Object.fromEntries(key.map((column) => [column, `${column}-c`])),
        )
        .eq(shared, `${shared}-x`)
        .result();

      const lastColumn = key.at(-1);
      assert.isDefined(lastColumn);

      expect(both.error).toHaveProperty("code", "23505");
      expect(storedRows(table, state).map((row) => row[lastColumn])).toEqual([
        `${lastColumn}-a`,
        `${lastColumn}-b`,
      ]);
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

    const inserted = await new QueryBuilder("email_send_logs", state)
      .insert(row)
      .select("id, status")
      .single()
      .result();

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
      ...receiptInputs(stub(state)),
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
      ...receiptInputs(stub(state)),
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
            ...receiptInputs(postedReceiptClient(state)),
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
    const firstCall2 = appendAuditEvent.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[0]).toMatchObject({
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
      ...receiptInputs(stub(state)),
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
