import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import {
  EveNotificationDeferralUnrecorded,
  EveNotificationDeliveredUnrecorded,
  EveNotificationReportRefusal,
  createEveNotificationChannelDefaults,
  deliverEveNotificationRecord,
  prepareEveNotificationEnvelope,
} from "@asym/api/eve/notifications";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  NOW,
  TENANT_ID,
  finding,
  governance,
  storedRecord,
} from "./eve-notification-test-fixture";

import type { EveNotificationRecord } from "@asym/api/eve/notifications";

import type { Json } from "@asym/database/types";

type RpcAnswer = {
  data: Record<string, Json | undefined> | null;
  error: { code?: string; message: string } | null;
};

describe("Eve operator notification delivery: the time left and the budget window's wait as the database answered them, and the one Discord organization", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function discordDelivery(
    answered?: {
      secondsLeft: number;
      measuredFromMs: number;
      answeredAtMs?: number;
      leaseSeconds?: number;
    },
    tenantId = TENANT_ID,
    lookupFaults = 0,
  ) {
    const deliveryWindow = answered && {
      ...answered,
      answeredAtMs: answered.answeredAtMs ?? answered.measuredFromMs,
      leaseSeconds: answered.leaseSeconds ?? 120,
    };

    let faultsLeft = lookupFaults;

    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", tenantId);
    const insertAudit = vi.fn().mockResolvedValue({ error: null });

    const rpc = vi.fn(
      async (
        _name: string,
        args: Record<string, Json>,
      ): Promise<RpcAnswer> => ({
        data: { tenant_id: tenantId, notification_id: args.p_notification_id },
        error: null,
      }),
    );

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

    const deliver = () => {
      const discordDefaults = createEveNotificationChannelDefaults({
        policyVersion: 7,
        tenantId,
      })[1];

      assert.isDefined(discordDefaults);

      const record: EveNotificationRecord = {
        id: recordId,
        tenantId,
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
      };

      return deliverEveNotificationRecord({
        config: {
          ...discordDefaults,
          enabled: true,
          paused: false,
        },
        consultPolicy,
        governance,
        identity: createServiceEveAuditIdentity({
          initiatorId: recordId,
          initiatorType: "schedule",
          serviceId: "eve-notification-delivery",
          tenantId,
        }),
        recipientEligible: null,
        record: deliveryWindow ? { ...record, deliveryWindow } : record,
        supabaseAdmin: createFakeSupabaseClient(async (input, init) => {
          const { pathname, searchParams } = postgrestRequestUrl(input);

          if (pathname.startsWith("/rest/v1/rpc/")) {
            const result = await rpc(
              pathname.slice("/rest/v1/rpc/".length),
              await parsePostgrestJsonBody(
                init,
                z.record(z.string(), z.json()),
              ),
            );

            return result.error
              ? Response.json(result.error, { status: 400 })
              : Response.json(result.data);
          }

          if (
            pathname === "/rest/v1/eve_audit_events" &&
            init?.method === "POST"
          ) {
            await insertAudit(await parsePostgrestJsonBody(init, z.json()));

            return new Response(null, { status: 201 });
          }

          if (pathname !== "/rest/v1/eve_notification_records") {
            throw new Error(`Unexpected table: ${pathname}`);
          }

          if (faultsLeft > 0) {
            faultsLeft -= 1;

            return Response.json(
              { message: "connection reset" },
              { status: 400 },
            );
          }

          const query = storedRecord(recordId, tenantId).select(
            searchParams.get("select") ?? "",
          );

          for (const [key, value] of searchParams) {
            if (key !== "select") {
              if (!value.startsWith("eq.")) {
                throw new Error("Unexpected record filter");
              }

              query.eq(key, value.slice(3));
            }
          }

          return Response.json((await query).data);
        }),
        dependencies: { fetchDiscord },
      });
    };

    return { consultPolicy, deliver, fetchDiscord, insertAudit, rpc };
  }

  it("AL-2910: a post the provider refuses is audited as failed with its reason", async () => {
    const run = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: performance.now(),
      answeredAtMs: performance.now(),
    });

    run.fetchDiscord.mockResolvedValue(new Response(null, { status: 404 }));

    await run.deliver();

    const namesTheReason: unknown = expect.stringContaining(
      '"errorCode":"discord_http_404"',
    );

    expect(run.insertAudit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "notification.delivery_failed",
        evidence_summary: namesTheReason,
        result: "failed",
      }),
    );
  });

  it("item 5: a record claimed one second before its deadline whose delivery starts two seconds later is not sent: the database's answer and a monotonic clock decide, and it ends as today's deadline-passed outcome", async () => {
    const run = discordDelivery({
      secondsLeft: 1,
      measuredFromMs: performance.now() - 2000,
    });

    await run.deliver();

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall = run.rpc.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toBe("complete_eve_notification_attempt");
    const firstCall1 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[1]).toMatchObject({
      p_status: "cancelled",
      p_provider_response_class: "policy_suppressed",
      p_retry_delay_seconds: null,
    });
    expect(run.insertAudit).toHaveBeenCalledOnce();
    const firstCall2 = run.insertAudit.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_suppressed" }),
    );
    const firstCall3 = run.insertAudit.mock.calls[0];
    assert.isDefined(firstCall3);
    expect(JSON.stringify(firstCall3[0])).toContain("notification_expired");
  });

  it("item 5: a record whose deadline the worker's own clock would call passed is sent while the database's answer leaves time", async () => {
    const run = discordDelivery({
      secondsLeft: 600,
      measuredFromMs: performance.now(),
    });

    run.fetchDiscord.mockResolvedValue(
      Response.json({ id: "provider-message" }, { status: 200 }),
    );
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2100-01-01") });

    try {
      await run.deliver();
    } finally {
      vi.useRealTimers();
    }

    expect(run.fetchDiscord).toHaveBeenCalledOnce();
    const lastRpc = run.rpc.mock.calls.at(-1);
    assert.isDefined(lastRpc);
    expect(lastRpc[1]).toMatchObject({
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
      elapsed += 2000;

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

    expect(run.consultPolicy).toHaveBeenCalledOnce();
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall4 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall4);
    expect(firstCall4[1]).toMatchObject({
      p_status: "cancelled",
      p_provider_response_class: "policy_suppressed",
      p_retry_delay_seconds: null,
    });
    const lastAudit = run.insertAudit.mock.calls.at(-1);
    assert.isDefined(lastAudit);
    expect(lastAudit[0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_suppressed" }),
    );
    expect(JSON.stringify(lastAudit[0])).toContain("notification_expired");
  });

  it("late item 2: any spelling of EVE_GITHUB_TENANT_ID that turns the sweep on names the same organization for the Discord check: an uppercase id with spaces posts that organization's record", async () => {
    const tenant = "abcdef12-3456-4abc-8def-abcdefabcdef";

    const run = discordDelivery(
      { secondsLeft: 600, measuredFromMs: performance.now() },
      tenant,
    );

    vi.stubEnv("EVE_GITHUB_TENANT_ID", ` ${tenant.toUpperCase()} `);
    run.fetchDiscord.mockResolvedValue(
      Response.json({ id: "provider-message" }, { status: 200 }),
    );

    await run.deliver();

    expect(run.fetchDiscord).toHaveBeenCalledOnce();
    const lastRpc = run.rpc.mock.calls.at(-1);
    assert.isDefined(lastRpc);
    expect(lastRpc[1]).toMatchObject({
      p_status: "delivered",
    });
  });

  it("R2: a consult paused by the organization's spent hourly budget defers the record by the wait the database answered, unsent, not suppressed and with no attempt counted", async () => {
    const run = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: performance.now(),
    });

    run.consultPolicy.mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "pause",
      reason: "budget_exhausted",
      retryAfterSeconds: 1234,
      trustZone: "engineering",
      writeClass: "operational",
    });

    await run.deliver();

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall5 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall5);
    expect(firstCall5[0]).toBe("defer_eve_notification_attempt");
    const firstCall6 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall6);
    expect(firstCall6[1]).toEqual({
      p_notification_id: "bcdefabc-defa-4bcd-8efa-bcdefabcdefa",
      p_lease_token: "55555555-5555-4555-8555-555555555555",
      p_delay_seconds: 1234,
      p_provider_response_class: "budget_exhausted",
    });
  });

  it("R2: a refusal that names no wait still ends the record suppressed with its reason", async () => {
    const run = discordDelivery({
      secondsLeft: 3600,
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
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall7 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall7);
    expect(firstCall7[0]).toBe("complete_eve_notification_attempt");
    const firstCall8 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall8);
    expect(firstCall8[1]).toMatchObject({
      p_status: "suppressed",
      p_error_code: "governance_blocked",
      p_provider_response_class: "policy_denied",
    });
  });

  it("AL-2681 late finding 3 and review note 3: a record whose countdown has run out while the database's deadline may still be ahead (its claim's ask took 20 s, its answer came at once, so up to 20 s may be left) is neither sent nor cancelled: it is deferred, with no attempt counted, for a one-second recheck, so a notice still inside its window is tried again inside it, not after it", async () => {
    const spy = vi.spyOn(performance, "now").mockReturnValue(10_000);

    const run = discordDelivery({
      secondsLeft: 20,
      measuredFromMs: -10_000,
      answeredAtMs: 9990,
    });

    try {
      await run.deliver();
    } finally {
      spy.mockRestore();
    }

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall9 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall9);
    expect(firstCall9[0]).toBe("defer_eve_notification_attempt");
    const firstCall10 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall10);
    expect(firstCall10[1]).toMatchObject({
      p_delay_seconds: 1,
      p_provider_response_class: "deadline_unconfirmed",
    });
    const lastAudit = run.insertAudit.mock.calls.at(-1);
    assert.isDefined(lastAudit);
    expect(lastAudit[0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_deferred" }),
    );
  });

  it("AL-2681 late finding 3: the same holds when the countdown runs out during the policy consult, just before the send", async () => {
    let clock = 12_000;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);

    const run = discordDelivery({
      secondsLeft: 2.5,
      measuredFromMs: 10_000,
      answeredAtMs: 11_900,
    });

    run.consultPolicy.mockImplementation(async () => {
      clock += 1200;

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

    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall11 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall11);
    expect(firstCall11[0]).toBe("defer_eve_notification_attempt");
    const firstCall12 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall12);
    expect(firstCall12[1]).toMatchObject({
      p_delay_seconds: 1,
      p_provider_response_class: "deadline_unconfirmed",
    });
  });

  it("ISM-10: a Discord record claimed 100 s ago on a 120 s lease is not posted: another sweep may reclaim it before the 10 s send and its report finish, so it is deferred unsent, with no attempt counted and no budget spent on a policy consult, for a one-second re-claim", async () => {
    const spy = vi.spyOn(performance, "now").mockReturnValue(200_000);

    const run = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: 100_000,
    });

    try {
      await run.deliver();
    } finally {
      spy.mockRestore();
    }

    expect(run.consultPolicy).not.toHaveBeenCalled();
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const deferCall = run.rpc.mock.calls[0];
    assert.isDefined(deferCall);
    expect(deferCall[0]).toBe("defer_eve_notification_attempt");
    expect(deferCall[1]).toMatchObject({
      p_lease_token: "55555555-5555-4555-8555-555555555555",
      p_delay_seconds: 1,
      p_provider_response_class: "lease_unconfirmed",
    });
    const lastAudit = run.insertAudit.mock.calls.at(-1);
    assert.isDefined(lastAudit);
    expect(lastAudit[0]).toEqual(
      expect.objectContaining({ action: "notification.delivery_deferred" }),
    );
  });

  it("ISM-10: the lease is measured again just before the send: a lease that runs short while the policy is consulted defers the record unsent", async () => {
    let clock = 80_000;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);

    const run = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: 0,
    });

    run.consultPolicy.mockImplementation(async () => {
      clock += 15_000;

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

    expect(run.consultPolicy).toHaveBeenCalledOnce();
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).toHaveBeenCalledOnce();
    const deferCall = run.rpc.mock.calls[0];
    assert.isDefined(deferCall);
    expect(deferCall[0]).toBe("defer_eve_notification_attempt");
    expect(deferCall[1]).toMatchObject({
      p_delay_seconds: 1,
      p_provider_response_class: "lease_unconfirmed",
    });
  });

  it("ISM-10: a Discord record whose lease surely outlasts the 10 s send and a 20 s report margin is posted once and recorded delivered", async () => {
    const spy = vi.spyOn(performance, "now").mockReturnValue(189_000);

    const run = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: 100_000,
    });

    run.fetchDiscord.mockResolvedValue(
      Response.json({ id: "provider-message" }, { status: 200 }),
    );

    try {
      await run.deliver();
    } finally {
      spy.mockRestore();
    }

    expect(run.fetchDiscord).toHaveBeenCalledOnce();
    const lastRpc = run.rpc.mock.calls.at(-1);
    assert.isDefined(lastRpc);
    expect(lastRpc[0]).toBe("complete_eve_notification_attempt");
    expect(lastRpc[1]).toMatchObject({ p_status: "delivered" });
  });

  it("AL-2681 late finding 6: a send the provider accepted is recorded delivered once the failed lookup before it succeeds, with no second send; when the record still cannot be written, delivery says the send succeeded unrecorded, and a stale lease is not asked again", async () => {
    const answered = { secondsLeft: 600, measuredFromMs: performance.now() };

    const accepted = () =>
      Response.json({ id: "provider-message" }, { status: 200 });

    const once = discordDelivery(answered, TENANT_ID, 1);
    once.fetchDiscord.mockResolvedValue(accepted());
    await once.deliver();
    expect(once.fetchDiscord).toHaveBeenCalledOnce();
    expect(
      once.rpc.mock.calls.map(([name, args]) => [name, args.p_status]),
    ).toEqual([["complete_eve_notification_attempt", "delivered"]]);

    const twice = discordDelivery(answered, TENANT_ID, 2);
    twice.fetchDiscord.mockResolvedValue(accepted());
    const failure = await twice.deliver().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveNotificationDeliveredUnrecorded);
    expect(twice.fetchDiscord).toHaveBeenCalledOnce();
    expect(twice.rpc).not.toHaveBeenCalled();

    const stale = discordDelivery(answered);
    stale.fetchDiscord.mockResolvedValue(accepted());
    stale.rpc.mockResolvedValue({
      data: {
        outcome: "unknown_anchor",
        notification_id: "bcdefabc-defa-4bcd-8efa-bcdefabcdefa",
      },
      error: null,
    });
    await expect(stale.deliver()).rejects.toThrow(
      "stale_eve_notification_lease",
    );
    expect(stale.rpc).toHaveBeenCalledOnce();
  });

  it("AL-2681 review note 2: when the completion is refused by the database as a stale lease (SQLSTATE 55000), the delivered write is not asked again and the refusal stays typed", async () => {
    const answered = { secondsLeft: 600, measuredFromMs: performance.now() };
    const stale = discordDelivery(answered);
    stale.fetchDiscord.mockResolvedValue(
      Response.json({ id: "provider-message" }, { status: 200 }),
    );
    stale.rpc.mockResolvedValue({
      data: null,
      error: { code: "55000", message: "stale_eve_notification_lease" },
    });

    const failure = await stale.deliver().catch((error: unknown) => error);

    assert.instanceOf(failure, EveNotificationReportRefusal);
    expect(failure.message).toBe("stale_eve_notification_lease");
    expect(stale.fetchDiscord).toHaveBeenCalledOnce();
    expect(stale.rpc).toHaveBeenCalledOnce();
  });

  it("item 5: a record whose time left was never answered is not sent and not completed", async () => {
    const run = discordDelivery();

    await expect(run.deliver()).rejects.toThrow("delivery window");
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).not.toHaveBeenCalled();
  });

  it("AL-2681 carry 10: a deferral write error before commit throws EveNotificationDeferralUnrecorded instead of consuming an attempt", async () => {
    const DeferralUnrecorded = EveNotificationDeferralUnrecorded;

    const budget = discordDelivery({
      secondsLeft: 3600,
      measuredFromMs: performance.now(),
    });

    budget.consultPolicy.mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "pause",
      reason: "budget_exhausted",
      retryAfterSeconds: 120,
      trustZone: "engineering",
      writeClass: "operational",
    });
    budget.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "connection reset" },
    });
    const budgetError = await budget.deliver().catch((error: unknown) => error);
    expect(budgetError).toBeInstanceOf(DeferralUnrecorded);
    expect(budget.rpc).toHaveBeenCalledOnce();
    const firstCall13 = budget.rpc.mock.calls[0];
    assert.isDefined(firstCall13);
    expect(firstCall13[0]).toBe("defer_eve_notification_attempt");

    const clock = 12_000;
    const spy = vi.spyOn(performance, "now").mockReturnValue(clock);

    try {
      const deadline = discordDelivery({
        secondsLeft: 1.5,
        measuredFromMs: 10_000,
        answeredAtMs: 11_900,
      });

      deadline.rpc.mockResolvedValueOnce({
        data: null,
        error: { message: "connection reset" },
      });

      const deadlineError = await deadline
        .deliver()
        .catch((error: unknown) => error);

      expect(deadlineError).toBeInstanceOf(DeferralUnrecorded);
      expect(deadline.rpc).toHaveBeenCalledOnce();
      const deferral = deadline.rpc.mock.calls[0];
      assert.isDefined(deferral);
      expect(deferral[0]).toBe("defer_eve_notification_attempt");
    } finally {
      spy.mockRestore();
    }
  });

  it("AL-2681 carry 14: synchronous deadline deferral and expiry sample the clock once so crossing the boundary cannot cancel while the window may still be open", async () => {
    let phase: "gate" | "pre-send" = "gate";
    let preSendCalls = 0;

    const spy = vi.spyOn(performance, "now").mockImplementation(() => {
      if (phase === "gate") {
        return 11_950;
      }

      preSendCalls += 1;

      return preSendCalls === 1 ? 12_499.5 : 12_500.5;
    });

    const run = discordDelivery({
      secondsLeft: 2.5,
      measuredFromMs: 10_000,
      answeredAtMs: 11_900,
    });

    run.consultPolicy.mockImplementation(async () => {
      phase = "pre-send";

      return {
        actionId: "engineering.notification.deliver",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      };
    });
    run.fetchDiscord.mockResolvedValue(
      Response.json({ id: "provider-message" }, { status: 200 }),
    );

    try {
      await run.deliver();
    } finally {
      spy.mockRestore();
    }

    expect(run.fetchDiscord).toHaveBeenCalledOnce();
    expect(run.rpc).toHaveBeenCalledOnce();
    const firstCall14 = run.rpc.mock.calls[0];
    assert.isDefined(firstCall14);
    expect(firstCall14[1]).toMatchObject({
      p_status: "delivered",
    });
  });
});
