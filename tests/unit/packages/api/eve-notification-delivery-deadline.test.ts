import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import {
  createEveNotificationChannelDefaults,
  deliverEveNotificationRecord,
  prepareEveNotificationEnvelope,
} from "@asym/api/eve/notifications";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NOW,
  TENANT_ID,
  finding,
  governance,
  storedRecord,
} from "./eve-notification-test-fixture";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

describe("Eve operator notification delivery: the time left and the budget window's wait as the database answered them, and the one Discord organization", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function discordDelivery(
    deliveryWindow?: {
      secondsLeft: number;
      measuredFromMs: number;
    },
    tenantId = TENANT_ID,
  ) {
    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", tenantId);
    const insertAudit = vi.fn().mockResolvedValue({ error: null });
    const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
      data: { tenant_id: tenantId, notification_id: args.p_notification_id },
      error: null,
    }));
    const fetchDiscord = vi.fn();
    const consultPolicy = vi.fn().mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "allow",
      reason: "operational_policy_allowed",
      trustZone: "engineering",
      writeClass: "operational",
    });
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });
    const recordId = "bcdefabc-defa-4bcd-8efa-bcdefabcdefa";
    const deliver = () =>
      deliverEveNotificationRecord({
        config: {
          ...createEveNotificationChannelDefaults({
            policyVersion: 7,
            tenantId: tenantId,
          })[1]!,
          enabled: true,
          paused: false,
        },
        consultPolicy,
        governance,
        identity: createServiceEveAuditIdentity({
          initiatorId: recordId,
          initiatorType: "schedule",
          serviceId: "eve-notification-delivery",
          tenantId: tenantId,
        }),
        record: {
          id: recordId,
          tenantId: tenantId,
          channel: "discord",
          destinationClass: "discord:ops-primary",
          envelope,
          dedupeKey: "f".repeat(64),
          idempotencyKey: `eve-notification/${"f".repeat(64)}`,
          status: "sending",
          attemptCount: 0,
          nextAttemptAt: NOW,
          deliveryExpiresAt: "2099-01-01T00:00:00.000Z",
          leaseToken: "55555555-5555-4555-8555-555555555555",
          ...(deliveryWindow ? { deliveryWindow } : {}),
        },
        supabaseAdmin: {
          from: vi.fn((table: string) => {
            if (table === "eve_audit_events") return { insert: insertAudit };
            if (table === "eve_notification_records")
              return storedRecord(recordId, tenantId);
            throw new Error(`Unexpected table: ${table}`);
          }),
          rpc,
        } as unknown as AdminSupabaseClient,
        dependencies: { fetchDiscord },
      });
    return { consultPolicy, deliver, fetchDiscord, insertAudit, rpc };
  }

  it("item 5: a record claimed one second before its deadline whose delivery starts two seconds later is not sent: the database's answer and a monotonic clock decide, and it ends as today's deadline-passed outcome", async () => {
    const run = discordDelivery({
      secondsLeft: 1,
      measuredFromMs: performance.now() - 2_000,
    });

    await run.deliver();

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls[0]![0]).toBe("complete_eve_notification_attempt");
    expect(run.rpc.mock.calls[0]![1]).toMatchObject({
      p_status: "cancelled",
      p_provider_response_class: "policy_suppressed",
      p_retry_delay_seconds: null,
    });
    expect(run.insertAudit).toHaveBeenCalledTimes(1);
    expect(run.insertAudit.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_suppressed" }),
    );
    expect(JSON.stringify(run.insertAudit.mock.calls[0]![0])).toContain(
      "notification_expired",
    );
  });

  it("item 5: a record whose deadline the worker's own clock would call passed is sent while the database's answer leaves time", async () => {
    const run = discordDelivery({
      secondsLeft: 600,
      measuredFromMs: performance.now(),
    });
    run.fetchDiscord.mockResolvedValue(
      new Response(JSON.stringify({ id: "provider-message" }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2100-01-01") });
    try {
      await run.deliver();
    } finally {
      vi.useRealTimers();
    }

    expect(run.fetchDiscord).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls.at(-1)![1]).toMatchObject({
      p_status: "delivered",
    });
  });

  it("item 5: a record whose time runs out while its policy is consulted is not sent: the time left is measured again just before the send", async () => {
    const run = discordDelivery({
      secondsLeft: 1,
      measuredFromMs: performance.now(),
    });
    const monotonic = performance.now.bind(performance);
    let elapsed = 0;
    const spy = vi
      .spyOn(performance, "now")
      .mockImplementation(() => monotonic() + elapsed);
    run.consultPolicy.mockImplementation(async () => {
      elapsed += 2_000;
      return {
        actionId: "engineering.notification.deliver",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      };
    });
    try {
      await run.deliver();
    } finally {
      spy.mockRestore();
    }

    expect(run.consultPolicy).toHaveBeenCalledTimes(1);
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls[0]![1]).toMatchObject({
      p_status: "cancelled",
      p_provider_response_class: "policy_suppressed",
      p_retry_delay_seconds: null,
    });
    expect(run.insertAudit.mock.calls.at(-1)![0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_suppressed" }),
    );
    expect(JSON.stringify(run.insertAudit.mock.calls.at(-1)![0])).toContain(
      "notification_expired",
    );
  });

  it("late item 2: any spelling of EVE_GITHUB_TENANT_ID that turns the sweep on names the same organization for the Discord check: an uppercase id with spaces posts that organization's record", async () => {
    const tenant = "abcdef12-3456-4abc-8def-abcdefabcdef";
    const run = discordDelivery(
      { secondsLeft: 600, measuredFromMs: performance.now() },
      tenant,
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", ` ${tenant.toUpperCase()} `);
    run.fetchDiscord.mockResolvedValue(
      new Response(JSON.stringify({ id: "provider-message" }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );

    await run.deliver();

    expect(run.fetchDiscord).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls.at(-1)![1]).toMatchObject({
      p_status: "delivered",
    });
  });

  it("R2: a consult paused by the organization's spent hourly budget defers the record by the wait the database answered, unsent, not suppressed and with no attempt counted", async () => {
    const run = discordDelivery({
      secondsLeft: 3_600,
      measuredFromMs: performance.now(),
    });
    run.consultPolicy.mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "pause",
      reason: "budget_exhausted",
      retryAfterSeconds: 1_234,
      trustZone: "engineering",
      writeClass: "operational",
    });

    await run.deliver();

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls[0]![0]).toBe("defer_eve_notification_attempt");
    expect(run.rpc.mock.calls[0]![1]).toEqual({
      p_notification_id: "bcdefabc-defa-4bcd-8efa-bcdefabcdefa",
      p_lease_token: "55555555-5555-4555-8555-555555555555",
      p_delay_seconds: 1_234,
      p_provider_response_class: "budget_exhausted",
    });
  });

  it("R2: a refusal that names no wait still ends the record suppressed with its reason", async () => {
    const run = discordDelivery({
      secondsLeft: 3_600,
      measuredFromMs: performance.now(),
    });
    run.consultPolicy.mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "deny",
      reason: "governance_blocked",
      trustZone: "engineering",
      writeClass: "operational",
    });

    await run.deliver();

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledTimes(1);
    expect(run.rpc.mock.calls[0]![0]).toBe("complete_eve_notification_attempt");
    expect(run.rpc.mock.calls[0]![1]).toMatchObject({
      p_status: "suppressed",
      p_error_code: "governance_blocked",
      p_provider_response_class: "policy_denied",
    });
  });

  it("item 5: a record whose time left was never answered is not sent and not completed", async () => {
    const run = discordDelivery();

    await expect(run.deliver()).rejects.toThrow("delivery window");
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).not.toHaveBeenCalled();
  });
});
