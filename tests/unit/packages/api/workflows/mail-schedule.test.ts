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

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: (name: string) => {
    expect(name).toBe("mail_schedule");
    return adminClient;
  },
}));

import { runMailPart } from "../../../../../packages/api/src/email/mail-part";
import {
  mailSchedule,
  mailScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/mail-schedule";

import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";

const TENANT = "11111111-1111-4111-8111-111111111111";
const GIFT = "22222222-2222-4222-8222-222222222222";

function sweepRow(overrides: Record<string, unknown>) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: TENANT,
    purpose: "receipt",
    source_kind: "staged_gift",
    source_id: GIFT,
    staged_gift_id: GIFT,
    recipient_kind: "donor",
    recipient_id: "44444444-4444-4444-8444-444444444444",
    submission_key: `donation-receipt/${TENANT}/d/${GIFT}`,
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

describe("AL-2681 P3: the mail schedule takes up delivery records that ended part way", () => {
  it("runs every 30 minutes, once at a time, with no retries of its own", () => {
    expect(mailSchedule.opts.id).toBe("mail-schedule");
    expect(mailSchedule.opts.triggers).toEqual([{ cron: "*/30 * * * *" }]);
    expect(mailSchedule.opts.retries).toBe(0);
    expect(mailSchedule.opts.concurrency).toEqual([{ limit: 1 }]);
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
