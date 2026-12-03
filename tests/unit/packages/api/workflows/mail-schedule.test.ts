import { describe, expect, it, vi } from "vitest";

const adminClient = vi.hoisted(() => ({
  rpc: vi.fn(async (fn: string) =>
    fn === "mail_delivery_sweep"
      ? { data: { expired: 0, rows: [] }, error: null }
      : { data: null, error: { message: "unexpected" } },
  ),
  from: vi.fn(() => {
    throw new Error("an empty sweep reads no table");
  }),
}));

const admin = vi.hoisted(() => ({ client: null as unknown }));
const sendEmailMock = vi.hoisted(() => vi.fn());
const auditMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: (name: string) => {
    expect(name).toBe("mail_schedule");
    return admin.client ?? adminClient;
  },
}));

vi.mock("@asym/email", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendEmail: sendEmailMock,
}));

vi.mock("@asym/lib/audit/logger", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logSystemAuditEvent: auditMock,
}));

vi.mock(
  "../../../../../packages/api/src/email/settings-store",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readTenantEmailSettings: async () => ({
      is_connected: true,
      resend_api_key_encrypted: "fixture-sealed",
      default_from_email: "receipts@example.test",
      default_from_name: "Receipts",
      reply_to_email: null,
    }),
  }),
);

vi.mock(
  "../../../../../packages/api/src/email/crypto",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    decryptResendApiKey: () => "fixture-not-a-key",
  }),
);

import { runMailPart } from "../../../../../packages/api/src/email/mail-part";
import {
  mailSchedule,
  mailScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/mail-schedule";

import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";

const TENANT = "11111111-1111-4111-8111-111111111111";
const GIFT = "22222222-2222-4222-8222-222222222222";
const RECORD = "33333333-3333-4333-8333-333333333333";
const DONOR = "44444444-4444-4444-8444-444444444444";
const PROFILE = "55555555-5555-4555-8555-555555555555";
const OTHER_DONOR = "66666666-6666-4666-8666-666666666666";
const MOVED = "77777777-7777-4777-8777-777777777777";
const NOTICE = "88888888-8888-4888-8888-888888888888";
const UPDATED = "99999999-9999-4999-8999-999999999999";
const KEY = `donation-receipt/${TENANT}/d/${GIFT}`;

function sweepRow(overrides: Record<string, unknown>) {
  return {
    id: RECORD,
    tenant_id: TENANT,
    purpose: "receipt",
    source_kind: "staged_gift",
    source_id: GIFT,
    staged_gift_id: GIFT,
    recipient_kind: "donor",
    recipient_id: DONOR,
    submission_key: KEY,
    status: "pending",
    requested_at: "2026-12-03T10:00:00.000Z",
    resend_of: null,
    ...overrides,
  };
}

function deps(): MailDependencies & { sendEmail: ReturnType<typeof vi.fn> } {
  return {
    sendEmail: vi.fn(),
    readSender: vi.fn(async () => null),
    evaluateConsent: vi.fn(),
  } as never;
}

function recordingClient(rows: unknown[]) {
  const rpcs: Array<[string, Record<string, unknown>]> = [];
  const reads: Array<{ table: string; calls: Array<[string, unknown[]]> }> = [];
  const tableRows: Record<string, unknown> = {
    staged_gifts: {
      id: GIFT,
      tenant_id: TENANT,
      donation_id: "d",
      donor_id: DONOR,
      amount: 2500,
      currency: "usd",
      intake_format: "legacy_header",
      status: "received",
    },
    donors: {
      id: DONOR,
      profile_id: PROFILE,
      name: null,
      email: "giver@example.test",
      do_not_email: false,
      do_not_contact: false,
    },
    profiles: { email: "giver@example.test", display_name: "Giver" },
    email_suppressions: [],
  };
  const answers: Record<string, Record<string, unknown>> = {
    mail_delivery_sweep: { expired: 1, rows },
    mail_delivery_open: {
      id: RECORD,
      status: "pending",
      created: false,
      requested_at: "2026-12-03T10:00:00.000Z",
    },
    mail_delivery_claim: {
      id: RECORD,
      claimed: true,
      status: "submitting",
      submission_key: KEY,
    },
    mail_delivery_settle: { id: RECORD, status: "sent", message_id: "msg_1" },
  };
  return {
    rpcs,
    reads,
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      rpcs.push([fn, args]);
      const data = answers[fn];
      return data
        ? { data, error: null }
        : { data: null, error: { message: "unexpected" } };
    }),
    from: vi.fn((table: string) => {
      const read = { table, calls: [] as Array<[string, unknown[]]> };
      reads.push(read);
      const answer = { data: tableRows[table] ?? null, error: null };
      const chain: object = new Proxy(
        {},
        {
          get: (_target, name) => {
            if (name === "then")
              return (resolve: (value: unknown) => void) => resolve(answer);
            return (...args: unknown[]) => {
              read.calls.push([String(name), args]);
              return name === "single" || name === "maybeSingle"
                ? Promise.resolve(answer)
                : chain;
            };
          },
        },
      );
      return chain;
    }),
  };
}

const unique = (values: unknown[]) => [...new Set(values)].sort();

describe("AL-2681 P3: the mail schedule takes up delivery records that ended part way", () => {
  it("runs every 30 minutes, once at a time, with no retries of its own", () => {
    expect(mailSchedule.opts.id).toBe("mail-schedule");
    expect(mailSchedule.opts.triggers).toEqual([{ cron: "*/30 * * * *" }]);
    expect(mailSchedule.opts.retries).toBe(0);
    expect(mailSchedule.opts.concurrency).toEqual([{ limit: 1 }]);
  });

  it("W8-R42: its registered handler takes no step", async () => {
    adminClient.rpc.mockClear();
    const step = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("the mail schedule takes no step");
        },
      },
    );
    const handler = Reflect.get(mailSchedule, "fn") as (context: {
      step: unknown;
    }) => Promise<unknown>;
    await expect(handler({ step })).resolves.toMatchObject({ listed: 0 });
    expect(adminClient.rpc.mock.calls.map((call) => call[0])).toEqual([
      "mail_delivery_sweep",
    ]);
  });

  it("its handler returns what the run returns", async () => {
    const run = vi.fn(async () => ({ expired: 0, listed: 0 }));
    await expect(mailScheduleHandler(run)).resolves.toEqual({
      expired: 0,
      listed: 0,
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("its default run asks the sweep for a bounded list with the workflow's admin client and calls nothing when the list is empty", async () => {
    adminClient.rpc.mockClear();
    const result = await mailScheduleHandler();
    expect(adminClient.rpc.mock.calls).toEqual([
      ["mail_delivery_sweep", { p_limit: 25 }],
    ]);
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(result).toMatchObject({ expired: 0, listed: 0, failures: 0 });
  });

  it("W8-R42 pin: through the workflow's admin client the default run calls only the mail_delivery functions sweep, open, claim and settle, and only reads staged_gifts, donors, profiles and email_suppressions, under the swept record's organization; a notice and an updated receipt reach nothing", async () => {
    const client = recordingClient([
      sweepRow({}),
      sweepRow({ id: MOVED, recipient_id: OTHER_DONOR }),
      sweepRow({
        id: NOTICE,
        purpose: "correction_notice",
        source_kind: "operation_audit_event",
        staged_gift_id: null,
        recipient_kind: "profile",
      }),
      sweepRow({
        id: UPDATED,
        purpose: "updated_receipt",
        source_kind: "receipt_snapshot",
      }),
    ]);
    sendEmailMock.mockReset();
    sendEmailMock.mockResolvedValueOnce({
      success: true,
      messageId: "msg_1",
      correlationId: "c",
      recipientCount: 1,
    });
    admin.client = client;
    let result: unknown;
    try {
      result = await mailScheduleHandler();
    } finally {
      admin.client = null;
    }

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_delivery_open",
      "mail_delivery_claim",
      "mail_delivery_settle",
      "mail_delivery_claim",
    ]);
    expect(unique(client.rpcs.map(([fn]) => fn))).toEqual([
      "mail_delivery_claim",
      "mail_delivery_open",
      "mail_delivery_settle",
      "mail_delivery_sweep",
    ]);
    expect(unique(client.reads.map((read) => read.table))).toEqual([
      "donors",
      "email_suppressions",
      "profiles",
      "staged_gifts",
    ]);
    expect(
      unique(client.reads.flatMap((read) => read.calls.map(([m]) => m))),
    ).toEqual(["eq", "ilike", "limit", "maybeSingle", "select", "single"]);
    expect(client.reads.every((read) => read.calls[0]?.[0] === "select")).toBe(
      true,
    );
    for (const read of client.reads.filter((r) => r.table !== "profiles")) {
      expect(read.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
    }
    const tenantFilters = client.reads.flatMap((read) =>
      read.calls
        .filter(([m, args]) => m === "eq" && args[0] === "tenant_id")
        .map(([, args]) => args[1]),
    );
    expect(unique(tenantFilters)).toEqual([TENANT]);
    expect(
      unique(client.rpcs.slice(1).map(([, args]) => args.p_tenant_id)),
    ).toEqual([TENANT]);
    expect(client.rpcs[4]).toEqual([
      "mail_delivery_claim",
      { p_tenant_id: TENANT, p_id: MOVED, p_request_digest: "" },
    ]);
    const reached = JSON.stringify([client.rpcs, client.reads]);
    expect(reached).not.toContain(NOTICE);
    expect(reached).not.toContain(UPDATED);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
      idempotencyKey: KEY,
      tags: [{ name: "asym_record", value: "1" }],
    });
    expect(result).toMatchObject({
      expired: 1,
      listed: 4,
      skipped: 2,
      called: 1,
      sent: 1,
      abandoned: 1,
      failures: 0,
    });
  });

  it("a notice or an updated receipt is not taken up in P3, and a receipt whose source cannot be read stays for the next run: nothing is called or changed", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = {
      rpc: vi.fn(async (fn: string, args: unknown) => {
        calls.push([fn, args]);
        return fn === "mail_delivery_sweep"
          ? {
              data: {
                expired: 2,
                rows: [
                  sweepRow({
                    purpose: "correction_notice",
                    source_kind: "operation_audit_event",
                    staged_gift_id: null,
                    recipient_kind: "profile",
                  }),
                  sweepRow({
                    purpose: "updated_receipt",
                    source_kind: "receipt_snapshot",
                  }),
                  sweepRow({}),
                ],
              },
              error: null,
            }
          : { data: null, error: { message: "unexpected" } };
      }),
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: async () => ({
                data: null,
                error: { message: "canceling statement" },
              }),
            }),
          }),
        }),
      })),
    };
    const d = deps();
    const result = await runMailPart({
      supabaseAdmin: client as never,
      deps: d,
      limit: 10,
    });
    expect(calls).toEqual([["mail_delivery_sweep", { p_limit: 10 }]]);
    expect(d.sendEmail).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      expired: 2,
      listed: 3,
      skipped: 2,
      failures: 1,
      called: 0,
    });
  });

  it("a sweep the database refuses is reported as the part's error, and nothing is called", async () => {
    const client = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "42501", message: "permission denied" },
      })),
      from: vi.fn(),
    };
    const d = deps();
    const result = await runMailPart({
      supabaseAdmin: client as never,
      deps: d,
    });
    expect(result).toMatchObject({
      listed: 0,
      error: "mail_delivery_sweep: permission denied",
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(d.sendEmail).not.toHaveBeenCalled();
  });
});
