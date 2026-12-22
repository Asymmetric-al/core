import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";

import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import {
  createEveNotificationChannelDefaults,
  createEveNotificationDedupeKey,
  deliverEveNotificationRecord,
  evaluateEveNotificationGate,
  prepareEveNotificationEnvelope,
  renderEveDiscordNotification,
  resolveEveNotificationAttemptState,
} from "@asym/api/eve/notifications";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  NOW,
  TENANT_ID,
  finding,
  governance,
  storedRecord,
} from "./eve-notification-test-fixture";

import type { Json } from "@asym/database/types";

function deliveryClient(
  recordId: string,
  tenantId: string,
  insertAudit: (row: unknown) => Promise<{ error: null }>,
  rpc: (
    name: string,
    args: Record<string, Json>,
  ) => Promise<{ data: unknown; error: null }>,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname.startsWith("/rest/v1/rpc/")) {
      const result = await rpc(
        pathname.slice("/rest/v1/rpc/".length),
        await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
      );

      return Response.json(result.data);
    }

    if (pathname === "/rest/v1/eve_audit_events" && init?.method === "POST") {
      await insertAudit(await parsePostgrestJsonBody(init, z.json()));

      return new Response(null, { status: 201 });
    }

    if (pathname !== "/rest/v1/eve_notification_records") {
      throw new Error(`Unexpected table: ${pathname}`);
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
  });
}

describe("Eve operator notifications", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ships both channels disabled, paused, and minimal", () => {
    const configs = createEveNotificationChannelDefaults({
      policyVersion: 7,
      tenantId: TENANT_ID,
    });

    expect(configs.map((value) => value.channel)).toEqual(["email", "discord"]);
    expect(
      configs.every(
        (value) => !value.enabled && value.paused && !value.richDetailEnabled,
      ),
    ).toBe(true);
  });

  it("builds a strict safe envelope and strips URL credentials/query data", () => {
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });
    expect(envelope.safeReference).toBe(
      "https://github.com/Asymmetric-al/core/actions/runs/42",
    );
    expect(envelope.allowedDetails).toEqual({
      checkId: "42",
      workflowName: "CI @core",
    });
    expect(JSON.stringify(envelope)).not.toContain("ignoredRawLog");
    expect(JSON.stringify(envelope)).not.toContain("token=nope");
  });

  it("uses stable destination- and time-bucket dedupe keys", () => {
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });

    const input = {
      channel: "discord" as const,
      dedupeWindowSeconds: 3600,
      destinationClass: "discord:ops-primary",
      envelope,
    };

    expect(createEveNotificationDedupeKey(input)).toBe(
      createEveNotificationDedupeKey(input),
    );
    expect(
      createEveNotificationDedupeKey({
        ...input,
        destinationClass: "discord:secondary",
      }),
    ).not.toBe(createEveNotificationDedupeKey(input));
  });

  it("fails closed on pause, release, policy version, severity, and expiry", () => {
    const discordDefaults = createEveNotificationChannelDefaults({
      policyVersion: 7,
      tenantId: TENANT_ID,
    })[1];

    assert.isDefined(discordDefaults);

    const config = {
      ...discordDefaults,
      enabled: true,
      paused: false,
    };

    expect(
      evaluateEveNotificationGate({
        config,
        governance,
        severity: "high",
        now: NOW,
        sourcePolicyVersion: 7,
        expiresAt: "2026-07-18T10:00:00.000Z",
      }),
    ).toEqual({ allowed: true, reason: "allowed" });

    for (const candidate of [
      {
        config: { ...config, paused: true },
        governance,
        severity: "high" as const,
      },
      {
        config,
        governance: { ...governance, releaseEnabled: false },
        severity: "high" as const,
      },
      {
        config: { ...config, policyVersion: 6 },
        governance,
        severity: "high" as const,
      },
      { config, governance, severity: "medium" as const },
    ]) {
      expect(
        evaluateEveNotificationGate({
          ...candidate,
          now: NOW,
          sourcePolicyVersion: 7,
          expiresAt: "2026-07-18T10:00:00.000Z",
        }).allowed,
      ).toBe(false);
    }

    expect(
      evaluateEveNotificationGate({
        config,
        governance,
        severity: "high",
        now: NOW,
        sourcePolicyVersion: 7,
        expiresAt: NOW,
      }).reason,
    ).toBe("notification_expired");
  });

  it("backs off retryable attempts and stops at the configured bound, as a delay in whole seconds the database applies on its own clock (item 5)", () => {
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 0,
        maxAttempts: 3,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 60,
      }),
    ).toEqual({
      retryDelaySeconds: 60,
      retryable: true,
      status: "retryable_failed",
    });
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 1,
        maxAttempts: 3,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 30,
      }),
    ).toEqual({
      retryDelaySeconds: 60,
      retryable: true,
      status: "retryable_failed",
    });
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 9,
        maxAttempts: 20,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 3600,
      }).retryDelaySeconds,
    ).toBe(86_400);
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 2,
        maxAttempts: 3,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 60,
      }),
    ).toEqual({ retryable: false, status: "terminal_failed" });
  });

  it("keeps Discord mentions inert and rich details policy-bound", () => {
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });

    const minimal = renderEveDiscordNotification({
      envelope,
      richDetailEnabled: false,
    }).text;

    const rich = renderEveDiscordNotification({
      envelope,
      richDetailEnabled: true,
    }).text;

    expect(minimal).not.toContain("checkId");
    expect(rich).toContain("checkId: 42");
    expect(rich).not.toContain("@core");
    expect(rich.length).toBeLessThanOrEqual(2000);
  });

  it("rejects unsafe summaries before persistence or delivery", () => {
    expect(() =>
      prepareEveNotificationEnvelope({
        finding: { ...finding, decisionSummary: "donor@example.com failed" },
        now: NOW,
      }),
    ).toThrow("data boundary");
  });

  it("item 3: the Discord webhook is only the channel of the organization EVE_GITHUB_TENANT_ID names: another organization's Discord record is never posted, ends as a terminal failure whose reason names no content, and is audited", async () => {
    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", TENANT_ID);
    const other = "88888888-8888-4888-8888-888888888888";
    const recordId = "abcdefab-cdef-4abc-8def-abcdefabcdef";

    const insertAudit = vi
      .fn<(row: unknown) => Promise<{ error: null }>>()
      .mockResolvedValue({ error: null });

    const rpc = vi.fn(async (_name: string, args: Record<string, Json>) => ({
      data: { tenant_id: other, notification_id: args.p_notification_id },
      error: null,
    }));

    const supabaseAdmin = deliveryClient(recordId, other, insertAudit, rpc);

    const envelope = prepareEveNotificationEnvelope({
      finding: { ...finding, tenantId: other },
      now: NOW,
    });

    const fetchDiscord = vi.fn();
    const consultPolicy = vi.fn();

    const otherDefaults = createEveNotificationChannelDefaults({
      policyVersion: 7,
      tenantId: other,
    })[1];

    assert.isDefined(otherDefaults);

    await deliverEveNotificationRecord({
      config: {
        ...otherDefaults,
        enabled: true,
        paused: false,
      },
      consultPolicy,
      governance,
      identity: createServiceEveAuditIdentity({
        initiatorId: recordId,
        initiatorType: "schedule",
        serviceId: "eve-notification-delivery",
        tenantId: other,
      }),
      recipientEligible: null,
      record: {
        id: recordId,
        tenantId: other,
        channel: "discord",
        destinationClass: "discord:ops-primary",
        envelope,
        dedupeKey: "d".repeat(64),
        idempotencyKey: `eve-notification/${"d".repeat(64)}`,
        status: "sending",
        attemptCount: 0,
        nextAttemptAt: NOW,
        deliveryExpiresAt: envelope.expiresAt,
        leaseToken: "55555555-5555-4555-8555-555555555555",
      },
      supabaseAdmin,
      dependencies: { fetchDiscord },
    });

    expect(fetchDiscord).not.toHaveBeenCalled();
    expect(consultPolicy).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledOnce();
    const firstCall = rpc.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toBe("complete_eve_notification_attempt");
    const firstCall1 = rpc.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[1]).toMatchObject({
      p_notification_id: recordId,
      p_status: "terminal_failed",
      p_error_code: "discord_channel_of_another_organization",
      p_provider_response_class: "configuration_error",
      p_provider_message_id: null,
    });
    expect(insertAudit).toHaveBeenCalledOnce();
    const firstCall2 = insertAudit.mock.calls[0];
    assert.isDefined(firstCall2);
    const [auditRow] = firstCall2;
    expect(auditRow).toEqual(
      expect.objectContaining({
        action: "notification.delivery_failed",
        target: `notification:${recordId}`,
        run_id: null,
      }),
    );
    const written = JSON.stringify(auditRow);
    expect(written).not.toContain(envelope.decisionSummary);
    expect(written).not.toContain("workflow:42");
  });

  it("audits notification delivery without claiming a governance run", async () => {
    const recordId = "44444444-4444-4444-8444-444444444444";
    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", TENANT_ID);
    const insertAudit = vi.fn().mockResolvedValue({ error: null });

    const completeAttempt = vi.fn(
      async (_name: string, args: Record<string, Json>) => ({
        data: { tenant_id: TENANT_ID, notification_id: args.p_notification_id },
        error: null,
      }),
    );

    const supabaseAdmin = deliveryClient(
      recordId,
      TENANT_ID,
      insertAudit,
      completeAttempt,
    );

    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });

    const discordDefaults = createEveNotificationChannelDefaults({
      policyVersion: 7,
      tenantId: TENANT_ID,
    })[1];

    assert.isDefined(discordDefaults);

    await deliverEveNotificationRecord({
      config: {
        ...discordDefaults,
        enabled: true,
        paused: false,
      },
      consultPolicy: vi.fn().mockResolvedValue({
        actionId: "engineering.notification.deliver",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      }),
      governance,
      identity: createServiceEveAuditIdentity({
        initiatorId: "monitor:ci_failure",
        initiatorType: "schedule",
        serviceId: "eve-notification-delivery",
        tenantId: TENANT_ID,
      }),
      recipientEligible: null,
      record: {
        id: recordId,
        tenantId: TENANT_ID,
        channel: "discord",
        destinationClass: "discord:ops-primary",
        envelope,
        dedupeKey: "b".repeat(64),
        idempotencyKey: `eve-notification/${"b".repeat(64)}`,
        status: "sending",
        attemptCount: 0,
        nextAttemptAt: NOW,
        deliveryExpiresAt: envelope.expiresAt,
        leaseToken: "55555555-5555-4555-8555-555555555555",
        deliveryWindow: {
          secondsLeft: 3600,
          measuredFromMs: performance.now(),
          answeredAtMs: performance.now(),
          leaseSeconds: 120,
        },
      },
      supabaseAdmin,
      dependencies: {
        fetchDiscord: vi
          .fn()
          .mockResolvedValue(
            Response.json({ id: "provider-message" }, { status: 200 }),
          ),
      },
    });

    expect(insertAudit).toHaveBeenCalledTimes(2);

    for (const [auditRow] of insertAudit.mock.calls) {
      expect(auditRow).toEqual(expect.objectContaining({ run_id: null }));
      expect(auditRow).toHaveProperty(
        "target",
        expect.stringMatching(/^notification:/u),
      );
    }
  });
});

describe("AL-2910: an Eve notice by email while Core has no mail sender of its own", () => {
  const recordId = "66666666-6666-4666-8666-666666666666";
  const profileId = "77777777-7777-4777-8777-777777777777";

  async function deliverEmail(recipientEligible: boolean | null) {
    const insertAudit = vi
      .fn<(row: unknown) => Promise<{ error: null }>>()
      .mockResolvedValue({ error: null });

    const rpc = vi.fn(async (_name: string, args: Record<string, Json>) => ({
      data: { tenant_id: TENANT_ID, notification_id: args.p_notification_id },
      error: null,
    }));

    const consultPolicy = vi.fn().mockResolvedValue({
      actionId: "engineering.notification.deliver",
      decision: "allow",
      reason: "operational_policy_allowed",
      trustZone: "engineering",
      writeClass: "operational",
    });

    const fetchDiscord = vi.fn();
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });

    const emailDefaults = createEveNotificationChannelDefaults({
      policyVersion: 7,
      tenantId: TENANT_ID,
    })[0];

    assert.isDefined(emailDefaults);

    await deliverEveNotificationRecord({
      config: { ...emailDefaults, enabled: true, paused: false },
      consultPolicy,
      governance,
      identity: createServiceEveAuditIdentity({
        initiatorId: recordId,
        initiatorType: "schedule",
        serviceId: "eve-notification-delivery",
        tenantId: TENANT_ID,
      }),
      recipientEligible,
      record: {
        id: recordId,
        tenantId: TENANT_ID,
        channel: "email",
        destinationClass: `platform-owner:${profileId}`,
        recipientProfileId: profileId,
        envelope,
        dedupeKey: "c".repeat(64),
        idempotencyKey: `eve-notification/${"c".repeat(64)}`,
        status: "sending",
        attemptCount: 0,
        nextAttemptAt: NOW,
        deliveryExpiresAt: envelope.expiresAt,
        leaseToken: "88888888-8888-4888-8888-888888888888",
        deliveryWindow: {
          secondsLeft: 3600,
          measuredFromMs: performance.now(),
          answeredAtMs: performance.now(),
          leaseSeconds: 120,
        },
      },
      supabaseAdmin: deliveryClient(recordId, TENANT_ID, insertAudit, rpc),
      dependencies: { fetchDiscord },
    });

    expect(fetchDiscord).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledOnce();
    const completion = rpc.mock.calls[0];
    assert.isDefined(completion);
    expect(completion[0]).toBe("complete_eve_notification_attempt");

    return {
      audits: insertAudit.mock.calls.map(([row]) => row),
      completed: completion[1],
      consultPolicy,
    };
  }

  it("an operator's notice reads no organization's mail settings, ends for good on its first attempt before any policy is asked, and names the missing platform sender in its record and in its one audit event", async () => {
    const { audits, completed, consultPolicy } = await deliverEmail(true);

    expect(completed).toMatchObject({
      p_notification_id: recordId,
      p_status: "terminal_failed",
      p_provider_response_class: "configuration_error",
      p_error_code: "platform_sender_unavailable",
      p_provider_message_id: null,
      p_retry_delay_seconds: null,
    });
    expect(consultPolicy).not.toHaveBeenCalled();

    const namesTheReason: unknown = expect.stringContaining(
      '"errorCode":"platform_sender_unavailable"',
    );

    expect(audits).toEqual([
      expect.objectContaining({
        action: "notification.delivery_failed",
        evidence_summary: namesTheReason,
        result: "failed",
        target: `notification:${recordId}`,
      }),
    ]);
  });

  it.each([false, null])(
    "a notice whose recipient the database answers as %s is cancelled as ineligible before any policy is asked, and audited as suppressed for that reason",
    async (recipientEligible) => {
      const { audits, completed, consultPolicy } =
        await deliverEmail(recipientEligible);

      expect(completed).toMatchObject({
        p_status: "cancelled",
        p_provider_response_class: "recipient_ineligible",
        p_provider_message_id: null,
      });
      expect(consultPolicy).not.toHaveBeenCalled();

      const namesTheReason: unknown = expect.stringContaining(
        '"reason":"recipient_ineligible"',
      );

      expect(audits).toEqual([
        expect.objectContaining({
          action: "notification.delivery_suppressed",
          evidence_summary: namesTheReason,
          result: "skipped",
          target: `notification:${recordId}`,
        }),
      ]);
    },
  );
});
