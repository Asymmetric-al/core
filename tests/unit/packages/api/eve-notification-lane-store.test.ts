import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import {
  claimDueEveNotificationRecords,
  claimEveNotificationRecord,
  completeEveNotificationAttempt,
  deferEveNotificationAttempt,
  enqueueEveNotificationRecord,
  ensureEveNotificationChannelsForFinding,
  expireEveNotificationRecords,
} from "../../../../packages/api/src/eve/notifications/store";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type { EveNotificationRecord } from "../../../../packages/api/src/eve/notifications/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const R1 = "33333333-3333-4333-8333-333333333333";
const R2 = "44444444-4444-4444-8444-444444444444";
const R3 = "55555555-5555-4555-8555-555555555555";
const LEASE = "66666666-6666-4666-8666-666666666666";
const R4 = "77777777-7777-4777-8777-777777777777";
const F1 = "88888888-8888-4888-8888-888888888888";
const AT = "2026-07-18T09:30:00.000Z";

function row(id: string, tenant: string) {
  return {
    id,
    tenant_id: tenant,
    channel: "discord",
    destination_class: "discord:ops-primary",
    recipient_profile_id: null,
    safe_envelope: {
      version: "eve-notification-v1",
      eventId: id,
      eventType: "ci_failure",
      severity: "high",
      sourceKind: "engineering_monitor",
      sourceId: "monitor:ci_failure",
      targetId: "workflow:42",
      occurredAt: AT,
      decisionSummary: "The current CI revision failed deterministic checks.",
      allowedDetails: {},
      policyVersion: 7,
      redactionVersion: "eve-notification-redaction-v1",
      expiresAt: AT,
    } satisfies EveNotificationRecord["envelope"],
    dedupe_key: "a".repeat(64),
    idempotency_key: `eve-notification/${id}`,
    status: "sending",
    attempt_count: 0,
    next_attempt_at: AT,
    delivery_expires_at: AT,
    provider_message_id: null,
    provider_response_class: null,
    last_error_code: null,
    lease_token: LEASE,
  };
}

class RpcFault {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

type NotificationArgs = z.infer<typeof notificationArgs>;

const notificationArgs = z.looseObject({
  p_limit: z.number().optional(),
  p_notification_id: z.string().optional(),
  p_dedupe_key: z.string().optional(),
  p_finding_id: z.string().optional(),
});

function notificationClient(
  rpc: (
    name: string,
    args: NotificationArgs,
  ) => Promise<{ data: unknown; error: { message: string } | null }>,
  records?: ReturnType<
    typeof strictTableClient<{ id: string; tenant_id: string }>
  >,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (records && pathname === "/rest/v1/eve_notification_records") {
      const query = records
        .from("eve_notification_records")
        .select(searchParams.get("select") ?? "");

      for (const [key, value] of searchParams) {
        if (key !== "select") {
          if (!value.startsWith("eq.")) {
            throw new Error("Unexpected notification filter");
          }

          query.eq(key, value.slice(3));
        }
      }

      const result = await query;

      return Response.json(result.data);
    }

    const result = await rpc(
      pathname.replace("/rest/v1/rpc/", ""),
      await parsePostgrestJsonBody(init, notificationArgs),
    );

    if (result.error) {
      return Response.json(result.error, { status: 400 });
    }

    return result.data === undefined
      ? new Response(null, { status: 204 })
      : Response.json(result.data);
  });
}

function client(
  answers: Partial<
    Record<string, (args: NotificationArgs) => object | undefined>
  >,
) {
  const rpc = vi.fn(async (name: string, args: NotificationArgs) => {
    const answer = answers[name];

    if (!answer) {
      return { data: null, error: { message: `unexpected ${name}` } };
    }

    const data = answer(args);

    if (data instanceof RpcFault) {
      return { data: null, error: { message: data.message } };
    }

    return { data, error: null };
  });

  const records = strictTableClient({
    eve_notification_records: [
      { id: R1, tenant_id: T1 },
      { id: R2, tenant_id: T2 },
    ],
  });

  return {
    rpc,
    supabaseAdmin: notificationClient(rpc, records),
  };
}

function sequence(...answers: object[]) {
  return () => answers.shift();
}

function leased(tenant = T1): EveNotificationRecord {
  return {
    id: R1,
    tenantId: tenant,
    channel: "discord",
    destinationClass: "discord:ops-primary",
    envelope: row(R1, tenant).safe_envelope,
    dedupeKey: "a".repeat(64),
    idempotencyKey: `eve-notification/${R1}`,
    status: "sending",
    attemptCount: 0,
    nextAttemptAt: AT,
    deliveryExpiresAt: AT,
    leaseToken: LEASE,
  };
}

const noTenantArgument = (calls: [string, NotificationArgs | undefined][]) =>
  calls.every(
    ([, args]) =>
      !Object.keys(args ?? {}).some((key) => key.includes("tenant")),
  );

describe("the operator-notification lane's store calls (AL-2681)", () => {
  it("lists due anchors across organizations and claims each through its anchor, sending no organization", async () => {
    const { rpc, supabaseAdmin } = client({
      due_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
        { id: R3, tenant_id: T1 },
      ],
      claim_eve_notification_record: ({ p_notification_id: id }) => {
        if (id === R1) {
          return {
            tenant_id: T1,
            notification_id: R1,
            claimed: true,
            record: row(R1, T1),
          };
        }

        return id === R2
          ? { tenant_id: T2, notification_id: R2, claimed: false }
          : { outcome: "unknown_anchor", notification_id: R3 };
      },
    });

    const { records } = await claimDueEveNotificationRecords({
      limit: 50,
      supabaseAdmin,
    });

    expect(records.map((r) => [r.id, r.tenantId, r.leaseToken])).toEqual([
      [R1, T1, LEASE],
    ]);
    expect(rpc.mock.calls).toEqual([
      ["due_eve_notification_records", { p_limit: 50 }],
      [
        "claim_eve_notification_record",
        { p_notification_id: R1, p_lease_seconds: 120 },
      ],
      [
        "claim_eve_notification_record",
        { p_notification_id: R2, p_lease_seconds: 120 },
      ],
      [
        "claim_eve_notification_record",
        { p_notification_id: R3, p_lease_seconds: 120 },
      ],
    ]);
  });

  it("item 2: a failed claim never ends the list: every record claimed before and after it is returned, a claim that fails twice is reported and left as it was, and a record gone by the second ask is skipped", async () => {
    const { rpc, supabaseAdmin } = client({
      due_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
        { id: R3, tenant_id: T1 },
        { id: R4, tenant_id: T2 },
      ],
      claim_eve_notification_record: (() => {
        const r2 = sequence(
          new RpcFault("connection reset"),
          new RpcFault("connection reset"),
        );

        const r3 = sequence(new RpcFault("notification not found"), {
          outcome: "unknown_anchor",
          notification_id: R3,
        });

        return ({ p_notification_id: id }: NotificationArgs) => {
          if (id === R1) {
            return {
              tenant_id: T1,
              notification_id: R1,
              claimed: true,
              record: row(R1, T1),
            };
          }

          if (id === R2) {
            return r2();
          }

          if (id === R3) {
            return r3();
          }

          return {
            tenant_id: T2,
            notification_id: R4,
            claimed: true,
            record: row(R4, T2),
          };
        };
      })(),
    });

    const result = await claimDueEveNotificationRecords({
      limit: 50,
      supabaseAdmin,
    });

    expect(result.records.map((r) => r.id)).toEqual([R1, R4]);
    expect(result.failed).toEqual([
      { notificationId: R2, reason: "connection reset" },
    ]);
    expect(result.skipped).toBe(1);
    expect(
      rpc.mock.calls
        .filter(([name]) => name === "claim_eve_notification_record")
        .map(([, args]) => args.p_notification_id),
    ).toEqual([R1, R2, R2, R3, R3, R4]);
  });

  it("item 2: an expiry that errors is asked once more: gone by then is skipped, still failing is counted as failed, and the run goes on to the next record", async () => {
    const { rpc, supabaseAdmin } = client({
      expired_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
        { id: R3, tenant_id: T1 },
      ],
      expire_eve_notification_record: (() => {
        const r1 = sequence(
          new RpcFault(
            "expire_eve_notification_record: notification not found",
          ),
          { outcome: "unknown_anchor", notification_id: R1 },
        );

        const r2 = sequence(
          new RpcFault("canceling statement due to lock timeout"),
          new RpcFault("canceling statement due to lock timeout"),
        );

        return ({ p_notification_id: id }: NotificationArgs) => {
          if (id === R1) {
            return r1();
          }

          return id === R2
            ? r2()
            : { tenant_id: T1, notification_id: R3, expired: true };
        };
      })(),
    });

    await expect(
      expireEveNotificationRecords({ limit: 100, supabaseAdmin }),
    ).resolves.toMatchObject({
      listed: 3,
      expired: 1,
      skipped: 1,
      failed: 1,
      failures: [
        {
          notificationId: R2,
          reason: "canceling statement due to lock timeout",
        },
      ],
    });
    expect(
      rpc.mock.calls
        .filter(([name]) => name === "expire_eve_notification_record")
        .map(([, args]) => args.p_notification_id),
    ).toEqual([R1, R1, R2, R2, R3]);
  });

  it("late item 4: a claim answered for another organization than the listed anchor's ends the claims: nothing further is asked, and the refusal names its cause", async () => {
    const { supabaseAdmin } = client({
      due_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
      ],
      claim_eve_notification_record: (args) =>
        args.p_notification_id === R1
          ? {
              tenant_id: T2,
              notification_id: R1,
              claimed: true,
              record: row(R1, T2),
            }
          : {
              tenant_id: T2,
              notification_id: R2,
              claimed: true,
              record: row(R2, T2),
            },
    });

    const result = await claimDueEveNotificationRecords({
      limit: 50,
      supabaseAdmin,
    });

    expect(result.records).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.refusal).toBe(
      "Notification claim answered for another organization.",
    );
  });

  it("late item 4: a refusal of the whole run (permission denied, a function that does not exist) ends the claims after the records already claimed, with its cause, instead of being counted record by record", async () => {
    for (const fault of [
      { code: "42501", message: "permission denied for function claim" },
      { code: "PGRST202", message: "Could not find the function" },
    ]) {
      const rpc = vi.fn(async (name: string, args: NotificationArgs) => {
        if (name === "due_eve_notification_records") {
          return {
            data: [
              { id: R1, tenant_id: T1 },
              { id: R2, tenant_id: T1 },
              { id: R3, tenant_id: T1 },
            ],
            error: null,
          };
        }

        return args.p_notification_id === R1
          ? {
              data: {
                tenant_id: T1,
                notification_id: R1,
                claimed: true,
                record: row(R1, T1),
              },
              error: null,
            }
          : { data: null, error: fault };
      });

      const result = await claimDueEveNotificationRecords({
        limit: 50,
        supabaseAdmin: notificationClient(rpc),
      });

      expect(result.records.map((r) => r.id)).toEqual([R1]);
      expect(result.failed).toEqual([]);
      expect(result.refusal).toBe(fault.message);
      expect(
        rpc.mock.calls.filter(
          ([name, args]) =>
            name === "claim_eve_notification_record" &&
            args.p_notification_id === R3,
        ),
      ).toEqual([]);
    }
  });

  it("AL-2681 late finding 4: an expiry refused for the whole run ends the run with its cause and keeps what it did: the record expired before, the record that failed twice with its cause, and records remain", async () => {
    const rpc = vi.fn(async (name: string, args: NotificationArgs) => {
      if (name === "expired_eve_notification_records") {
        return {
          data: [
            { id: R1, tenant_id: T1 },
            { id: R2, tenant_id: T1 },
            { id: R3, tenant_id: T1 },
            { id: R4, tenant_id: T1 },
          ],
          error: null,
        };
      }

      if (args.p_notification_id === R1) {
        return {
          data: { tenant_id: T1, notification_id: R1, expired: true },
          error: null,
        };
      }

      if (args.p_notification_id === R2) {
        return { data: null, error: { message: "connection reset" } };
      }

      return {
        data: null,
        error: {
          code: "42501",
          message: "permission denied for function expire",
        },
      };
    });

    await expect(
      expireEveNotificationRecords({
        limit: 10,
        supabaseAdmin: notificationClient(rpc),
      }),
    ).resolves.toEqual({
      listed: 4,
      expired: 1,
      skipped: 0,
      failed: 1,
      failures: [{ notificationId: R2, reason: "connection reset" }],
      remaining: true,
      refusal: "permission denied for function expire",
    });
    expect(
      rpc.mock.calls
        .filter(([name]) => name === "expire_eve_notification_record")
        .map(([, args]) => args.p_notification_id),
    ).toEqual([R1, R2, R2, R3]);
  });

  it.each([
    {
      label: "for another organization",
      answer: { tenant_id: T2, notification_id: R2, expired: true },
    },
    {
      label: "gone, for another record",
      answer: { outcome: "unknown_anchor", notification_id: R3 },
    },
  ])(
    "AL-2681 late findings 2 and 5: an expiry answered $label ends the run and keeps what it did: the count already expired, and the refused record by its id with the cause",
    async ({ answer }) => {
      const { rpc, supabaseAdmin } = client({
        expired_eve_notification_records: () => [
          { id: R1, tenant_id: T1 },
          { id: R2, tenant_id: T1 },
          { id: R4, tenant_id: T1 },
        ],
        expire_eve_notification_record: (args) =>
          args.p_notification_id === R1
            ? { tenant_id: T1, notification_id: R1, expired: true }
            : answer,
      });

      await expect(
        expireEveNotificationRecords({ limit: 10, supabaseAdmin }),
      ).resolves.toEqual({
        listed: 3,
        expired: 1,
        skipped: 0,
        failed: 1,
        failures: [
          {
            notificationId: R2,
            reason: "Notification expiry answered for another organization.",
          },
        ],
        remaining: true,
        refusal: "Notification expiry answered for another organization.",
      });
      expect(
        rpc.mock.calls
          .filter(([name]) => name === "expire_eve_notification_record")
          .map(([, args]) => args.p_notification_id),
      ).toEqual([R1, R2]);
    },
  );

  it("AL-2681 late finding 2: a claim answered gone for another record is checked against its anchor like any answer: it ends the claims with that cause, and a single claim so answered is refused", async () => {
    const { rpc, supabaseAdmin } = client({
      due_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
      ],
      claim_eve_notification_record: () => ({
        outcome: "unknown_anchor",
        notification_id: R3,
      }),
    });

    await expect(
      claimDueEveNotificationRecords({ limit: 10, supabaseAdmin }),
    ).resolves.toEqual({
      failed: [],
      records: [],
      skipped: 0,
      refusal: "Notification claim answered for another organization.",
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    await expect(
      claimEveNotificationRecord({ notificationId: R1, supabaseAdmin }),
    ).rejects.toThrow("another organization");
  });

  it("AL-2681 late findings 3 and 20: on a controlled monotonic clock, a claim keeps the seconds the database answered as left, the time its ask was sent (the countdown's start) and the time its answer came (when the deadline has surely passed), and, for ISM-10, the lease seconds it asked for, for one claim and for the claims of a run", async () => {
    let clock = 1000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);

    const answer = {
      tenant_id: T1,
      notification_id: R1,
      claimed: true,
      delivery_seconds_left: 2,
      record: row(R1, T1),
    };

    const rpc = vi.fn(async (name: string, _args: NotificationArgs) => {
      if (name === "due_eve_notification_records") {
        return { data: [{ id: R1, tenant_id: T1 }], error: null };
      }

      clock += 3000;

      return { data: answer, error: null };
    });

    const supabaseAdmin = notificationClient(rpc);

    try {
      const record = await claimEveNotificationRecord({
        notificationId: R1,
        supabaseAdmin,
      });

      const run = await claimDueEveNotificationRecords({
        limit: 10,
        supabaseAdmin,
      });

      expect(record?.deliveryWindow).toEqual({
        secondsLeft: 2,
        measuredFromMs: 1000,
        answeredAtMs: 4000,
        leaseSeconds: 120,
      });
      expect(run.records[0]?.deliveryWindow).toEqual({
        secondsLeft: 2,
        measuredFromMs: 4000,
        answeredAtMs: 7000,
        leaseSeconds: 120,
      });
      expect(rpc).toHaveBeenCalledWith(
        "claim_eve_notification_record",
        expect.objectContaining({ p_lease_seconds: 120 }),
      );
    } finally {
      now.mockRestore();
    }
  });

  it("refuses a claim whose echo names another organization than the record it returns", async () => {
    const { supabaseAdmin } = client({
      claim_eve_notification_record: () => ({
        tenant_id: T2,
        notification_id: R1,
        claimed: true,
        record: row(R1, T1),
      }),
    });

    await expect(
      claimEveNotificationRecord({ notificationId: R1, supabaseAdmin }),
    ).rejects.toThrow("organization");
  });

  it.each([
    {
      label: "busy, for another organization",
      answer: {
        tenant_id: T2,
        notification_id: R1,
        claimed: false,
        busy: true,
      },
    },
    {
      label: "not due, for another record",
      answer: { tenant_id: T1, notification_id: R3, claimed: false },
    },
  ])(
    "N6: a claim answered $label is checked against its anchor like a claimed one, and ends the run with that cause",
    async ({ answer }) => {
      const { rpc, supabaseAdmin } = client({
        due_eve_notification_records: () => [
          { id: R1, tenant_id: T1 },
          { id: R2, tenant_id: T2 },
        ],
        claim_eve_notification_record: () => answer,
      });

      const run = await claimDueEveNotificationRecords({
        limit: 10,
        supabaseAdmin,
      });

      expect(run).toEqual({
        failed: [],
        records: [],
        skipped: 0,
        refusal: "Notification claim answered for another organization.",
      });
      expect(rpc).toHaveBeenCalledTimes(2);
    },
  );

  it("N6: a single claim answered not due for another record is refused", async () => {
    const { supabaseAdmin } = client({
      claim_eve_notification_record: () => ({
        tenant_id: T1,
        notification_id: R3,
        claimed: false,
      }),
    });

    await expect(
      claimEveNotificationRecord({ notificationId: R1, supabaseAdmin }),
    ).rejects.toThrow("another organization");
  });

  it("completes and defers through the record alone, refuses a record that names another organization than its stored one before the database is asked to change it, and refuses a record that is gone", async () => {
    const { rpc, supabaseAdmin } = client({
      complete_eve_notification_attempt: () => ({
        tenant_id: T1,
        notification_id: R1,
      }),
      defer_eve_notification_attempt: () => ({
        tenant_id: T1,
        notification_id: R1,
      }),
    });

    await completeEveNotificationAttempt({
      providerResponseClass: "accepted",
      record: leased(),
      status: "delivered",
      supabaseAdmin,
    });
    await deferEveNotificationAttempt({
      delaySeconds: 900,
      providerResponseClass: "rate_limited",
      record: leased(),
      supabaseAdmin,
    });
    await completeEveNotificationAttempt({
      providerResponseClass: "transient_provider_error",
      record: leased(),
      retryDelaySeconds: 120,
      status: "retryable_failed",
      supabaseAdmin,
    });
    expect(rpc.mock.calls).toEqual([
      [
        "complete_eve_notification_attempt",
        {
          p_notification_id: R1,
          p_lease_token: LEASE,
          p_status: "delivered",
          p_provider_message_id: null,
          p_provider_response_class: "accepted",
          p_error_code: null,
          p_retry_delay_seconds: null,
        },
      ],
      [
        "defer_eve_notification_attempt",
        {
          p_notification_id: R1,
          p_lease_token: LEASE,
          p_delay_seconds: 900,
          p_provider_response_class: "rate_limited",
        },
      ],
      [
        "complete_eve_notification_attempt",
        {
          p_notification_id: R1,
          p_lease_token: LEASE,
          p_status: "retryable_failed",
          p_provider_message_id: null,
          p_provider_response_class: "transient_provider_error",
          p_error_code: null,
          p_retry_delay_seconds: 120,
        },
      ],
    ]);

    await expect(
      completeEveNotificationAttempt({
        providerResponseClass: "accepted",
        record: leased(T2),
        status: "delivered",
        supabaseAdmin,
      }),
    ).rejects.toThrow("organization");
    await expect(
      deferEveNotificationAttempt({
        delaySeconds: 900,
        providerResponseClass: "rate_limited",
        record: leased(T2),
        supabaseAdmin,
      }),
    ).rejects.toThrow("organization");
    expect(rpc).toHaveBeenCalledTimes(3);

    const gone = client({
      complete_eve_notification_attempt: () => ({
        outcome: "unknown_anchor",
        notification_id: R1,
      }),
      defer_eve_notification_attempt: () => ({
        outcome: "unknown_anchor",
        notification_id: R1,
      }),
    });

    await expect(
      completeEveNotificationAttempt({
        providerResponseClass: "accepted",
        record: leased(),
        status: "delivered",
        supabaseAdmin: gone.supabaseAdmin,
      }),
    ).rejects.toThrow("stale_eve_notification_lease");
    await expect(
      deferEveNotificationAttempt({
        delaySeconds: 900,
        providerResponseClass: "rate_limited",
        record: leased(),
        supabaseAdmin: gone.supabaseAdmin,
      }),
    ).rejects.toThrow("stale_eve_notification_lease");
  });

  it("expires one listed record per call and reports listed, expired and remaining", async () => {
    const { rpc, supabaseAdmin } = client({
      expired_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
        { id: R3, tenant_id: T1 },
      ],
      expire_eve_notification_record: ({ p_notification_id: id }) => {
        if (id === R1) {
          return { tenant_id: T1, notification_id: R1, expired: true };
        }

        return id === R2
          ? { tenant_id: T2, notification_id: R2, expired: false }
          : { outcome: "unknown_anchor", notification_id: R3 };
      },
    });

    await expect(
      expireEveNotificationRecords({ limit: 100, supabaseAdmin }),
    ).resolves.toMatchObject({
      listed: 3,
      expired: 1,
      failed: 0,
      remaining: false,
    });
    expect(rpc.mock.calls[0]).toEqual([
      "expired_eve_notification_records",
      { p_limit: 101 },
    ]);
    expect(rpc.mock.calls.slice(1)).toEqual([
      ["expire_eve_notification_record", { p_notification_id: R1 }],
      ["expire_eve_notification_record", { p_notification_id: R2 }],
      ["expire_eve_notification_record", { p_notification_id: R3 }],
    ]);
    expect(noTenantArgument(rpc.mock.calls)).toBe(true);
  });

  it("stops the retention run at its time budget and counts what it did not reach as remaining", async () => {
    const { rpc, supabaseAdmin } = client({
      expired_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
        { id: R3, tenant_id: T1 },
      ],
      expire_eve_notification_record: (args) => ({
        tenant_id: T1,
        notification_id: args.p_notification_id,
        expired: true,
      }),
    });

    const times = [0, 400, 1000, 1200];

    await expect(
      expireEveNotificationRecords({
        limit: 100,
        supabaseAdmin,
        budgetMs: 1000,
        now: () => times.shift() ?? 9999,
      }),
    ).resolves.toMatchObject({
      listed: 3,
      expired: 1,
      failed: 0,
      remaining: true,
    });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("item 7: the run asks for one row more than its page, expires only the page, and says whether records remain", async () => {
    const { rpc, supabaseAdmin } = client({
      expired_eve_notification_records: (args) =>
        [
          { id: R1, tenant_id: T1 },
          { id: R2, tenant_id: T2 },
          { id: R3, tenant_id: T1 },
        ].slice(0, Number(args.p_limit)),
      expire_eve_notification_record: (args) => ({
        tenant_id: args.p_notification_id === R2 ? T2 : T1,
        notification_id: args.p_notification_id,
        expired: true,
      }),
    });

    await expect(
      expireEveNotificationRecords({ limit: 2, supabaseAdmin }),
    ).resolves.toMatchObject({ listed: 2, expired: 2, remaining: true });
    expect(rpc.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ["expired_eve_notification_records", { p_limit: 3 }],
      ["expire_eve_notification_record", { p_notification_id: R1 }],
      ["expire_eve_notification_record", { p_notification_id: R2 }],
    ]);

    rpc.mockClear();
    await expect(
      expireEveNotificationRecords({ limit: 3, supabaseAdmin }),
    ).resolves.toMatchObject({ listed: 3, expired: 3, remaining: false });
  });

  it("item 7: a record left as it was (still failing after the second ask) means records remain", async () => {
    const { supabaseAdmin } = client({
      expired_eve_notification_records: () => [{ id: R1, tenant_id: T1 }],
      expire_eve_notification_record: () => new RpcFault("connection reset"),
    });

    await expect(
      expireEveNotificationRecords({ limit: 10, supabaseAdmin }),
    ).resolves.toMatchObject({ listed: 1, failed: 1, remaining: true });
  });

  it("item 11: a record another transaction holds is answered busy: it is skipped without being asked again, the run goes on, and records remain for the next run", async () => {
    const { rpc, supabaseAdmin } = client({
      expired_eve_notification_records: () => [
        { id: R1, tenant_id: T1 },
        { id: R2, tenant_id: T2 },
      ],
      expire_eve_notification_record: (args) =>
        args.p_notification_id === R1
          ? {
              tenant_id: T1,
              notification_id: R1,
              expired: false,
              busy: true,
            }
          : { tenant_id: T2, notification_id: R2, expired: true },
    });

    await expect(
      expireEveNotificationRecords({ limit: 10, supabaseAdmin }),
    ).resolves.toEqual({
      listed: 2,
      expired: 1,
      failed: 0,
      failures: [],
      skipped: 1,
      remaining: true,
    });
    expect(
      rpc.mock.calls
        .filter(([name]) => name === "expire_eve_notification_record")
        .map(([, args]) => args.p_notification_id),
    ).toEqual([R1, R2]);
  });

  it("the enqueue goes through the guarded commands by its finding: the channel defaults by the finding alone, the record with the finding and its delivery seconds, and no organization; a deduplicated record answers created false", async () => {
    const envelope = row(R1, T1).safe_envelope;

    const { rpc, supabaseAdmin } = client({
      ensure_eve_notification_channels: (args) => ({
        tenant_id: T1,
        finding_id: args.p_finding_id,
      }),
      enqueue_eve_notification_record: (args) => ({
        tenant_id: T1,
        finding_id: args.p_finding_id,
        notification_id: R1,
        created: args.p_dedupe_key === "a".repeat(64),
      }),
    });

    await ensureEveNotificationChannelsForFinding({
      findingId: F1,
      tenantId: T1,
      supabaseAdmin,
    });

    const created = await enqueueEveNotificationRecord({
      channel: "discord",
      dedupeKey: "a".repeat(64),
      deliverySeconds: 21_600,
      destinationClass: "discord:ops-primary",
      envelope,
      findingId: F1,
      idempotencyKey: `eve-notification/${"a".repeat(64)}`,
      supabaseAdmin,
      tenantId: T1,
    });

    const again = await enqueueEveNotificationRecord({
      channel: "email",
      dedupeKey: "b".repeat(64),
      deliverySeconds: 21_600,
      destinationClass: `platform-owner:${R2}`,
      envelope,
      findingId: F1,
      idempotencyKey: `eve-notification/${"b".repeat(64)}`,
      recipientProfileId: R2,
      supabaseAdmin,
      tenantId: T1,
    });

    expect(created).toEqual({ created: true, notificationId: R1 });
    expect(again).toEqual({ created: false, notificationId: R1 });
    expect(rpc.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ["ensure_eve_notification_channels", { p_finding_id: F1 }],
      [
        "enqueue_eve_notification_record",
        {
          p_finding_id: F1,
          p_channel: "discord",
          p_destination_class: "discord:ops-primary",
          p_recipient_profile_id: null,
          p_envelope: envelope,
          p_dedupe_key: "a".repeat(64),
          p_idempotency_key: `eve-notification/${"a".repeat(64)}`,
          p_delivery_seconds: 21_600,
        },
      ],
      [
        "enqueue_eve_notification_record",
        expect.objectContaining({
          p_channel: "email",
          p_recipient_profile_id: R2,
        }),
      ],
    ]);
  });

  it("an enqueue answered for another organization than its finding's, or for a finding that is gone, is refused, and so is an ensure answered for another organization", async () => {
    const envelope = row(R1, T1).safe_envelope;

    const request = (supabaseAdmin: AdminSupabaseClient) =>
      enqueueEveNotificationRecord({
        channel: "discord",
        dedupeKey: "c".repeat(64),
        deliverySeconds: 21_600,
        destinationClass: "discord:ops-primary",
        envelope,
        findingId: F1,
        idempotencyKey: `eve-notification/${"c".repeat(64)}`,
        supabaseAdmin,
        tenantId: T1,
      });

    const foreign = client({
      enqueue_eve_notification_record: (args) => ({
        tenant_id: T2,
        finding_id: args.p_finding_id,
        notification_id: R1,
        created: true,
      }),
      ensure_eve_notification_channels: (args) => ({
        tenant_id: T2,
        finding_id: args.p_finding_id,
      }),
    });

    const gone = client({
      enqueue_eve_notification_record: (args) => ({
        outcome: "unknown_anchor",
        finding_id: args.p_finding_id,
      }),
    });

    await expect(request(foreign.supabaseAdmin)).rejects.toThrow(
      "another organization",
    );
    await expect(request(gone.supabaseAdmin)).rejects.toThrow(
      "finding is gone",
    );
    await expect(
      ensureEveNotificationChannelsForFinding({
        findingId: F1,
        tenantId: T1,
        supabaseAdmin: foreign.supabaseAdmin,
      }),
    ).rejects.toThrow("another organization");
  });

  it("late item 6: the expiry starts no call, first or repeat, once its time budget has passed: an item whose first call failed past the budget is not asked again, is counted failed, and records remain", async () => {
    let clock = 0;

    const rpc = vi.fn(async (name: string, _args: NotificationArgs) => {
      if (name === "expired_eve_notification_records") {
        return {
          data: [
            { id: R1, tenant_id: T1 },
            { id: R2, tenant_id: T1 },
          ],
          error: null,
        };
      }

      clock += 25_000;

      return { data: null, error: { message: "connection reset" } };
    });

    const result = await expireEveNotificationRecords({
      budgetMs: 20_000,
      limit: 10,
      now: () => clock,
      supabaseAdmin: notificationClient(rpc),
    });

    expect(
      rpc.mock.calls
        .filter(([name]) => name === "expire_eve_notification_record")
        .map(([, args]) => args),
    ).toEqual([{ p_notification_id: R1 }]);
    expect(result).toMatchObject({ failed: 1, remaining: true });
  });
});
