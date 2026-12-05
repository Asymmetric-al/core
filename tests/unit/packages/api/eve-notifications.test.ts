import { randomBytes } from "node:crypto";

import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import {
  createEveNotificationChannelDefaults,
  createEveNotificationDedupeKey,
  deliverEveNotificationRecord,
  evaluateEveNotificationGate,
  prepareEveNotificationEnvelope,
  renderEveDiscordNotification,
  resolveEveNotificationAttemptState,
  sendEveNotificationEmail,
} from "@asym/api/eve/notifications";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mailRpc } from "./email/mail-gateway-emulation";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";

import type { EveEngineeringFinding } from "@asym/api/eve/engineering-monitors";
import type { EveGovernanceSnapshot } from "@asym/api/eve/governance";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-18T09:30:00.000Z";

const finding: EveEngineeringFinding = {
  id: "22222222-2222-4222-8222-222222222222",
  tenantId: TENANT_ID,
  monitorId: "monitor:ci_failure",
  runId: "33333333-3333-4333-8333-333333333333",
  signalType: "ci_failure",
  targetId: "workflow:42",
  targetRevision: "abc123",
  firstObservedAt: NOW,
  lastObservedAt: NOW,
  severity: "high",
  status: "open",
  dedupeKey: "a".repeat(64),
  policyVersion: 7,
  safeEvidence: {
    checkId: "42",
    workflowName: "CI @core",
    safeUrl: "https://github.com/Asymmetric-al/core/actions/runs/42?token=nope",
    repository: "Asymmetric-al/core",
    ignoredRawLog: "never include this",
  },
  decisionSummary: "The current CI revision failed deterministic checks.",
  observationCount: 1,
};

const governance: EveGovernanceSnapshot = {
  source: "persisted",
  releaseEnabled: true,
  emergencyOff: false,
  killSwitchState: {
    all_automation: false,
    active_runs: false,
    github_actions: false,
    production_writes: false,
    sandbox_networking: false,
    dynamic_workflows: false,
    model_policy_changes: false,
    force_approval: false,
  },
  policyStatus: "ready",
  stateVersion: 7,
  updatedAt: NOW,
};

function storedRecord(tenantId: string) {
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { tenant_id: tenantId },
          error: null,
        }),
      }),
    }),
  };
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
      dedupeWindowSeconds: 3_600,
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
    const config = {
      ...createEveNotificationChannelDefaults({
        policyVersion: 7,
        tenantId: TENANT_ID,
      })[1]!,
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
        outcome: { retryable: true, success: false, waitSeconds: 90.2 },
        retryBaseSeconds: 30,
      }),
    ).toEqual({
      retryDelaySeconds: 91,
      retryable: true,
      status: "retryable_failed",
    });
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 9,
        maxAttempts: 20,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 3_600,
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
    expect(rich.length).toBeLessThanOrEqual(2_000);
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
    const insertAudit = vi.fn().mockResolvedValue({ error: null });
    const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
      data: { tenant_id: other, notification_id: args.p_notification_id },
      error: null,
    }));
    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        if (table === "eve_audit_events") return { insert: insertAudit };
        if (table === "eve_notification_records") return storedRecord(other);
        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc,
    } as unknown as AdminSupabaseClient;
    const envelope = prepareEveNotificationEnvelope({
      finding: { ...finding, tenantId: other },
      now: NOW,
    });
    const recordId = "abcdefab-cdef-4abc-8def-abcdefabcdef";
    const fetchDiscord = vi.fn();
    const consultPolicy = vi.fn();

    await deliverEveNotificationRecord({
      config: {
        ...createEveNotificationChannelDefaults({
          policyVersion: 7,
          tenantId: other,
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
        tenantId: other,
      }),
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
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]![0]).toBe("complete_eve_notification_attempt");
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_notification_id: recordId,
      p_status: "terminal_failed",
      p_error_code: "discord_channel_of_another_organization",
      p_provider_response_class: "configuration_error",
      p_provider_message_id: null,
    });
    expect(insertAudit).toHaveBeenCalledTimes(1);
    const [auditRow] = insertAudit.mock.calls[0]!;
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
    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    vi.stubEnv("EVE_GITHUB_TENANT_ID", TENANT_ID);
    const insertAudit = vi.fn().mockResolvedValue({ error: null });
    const completeAttempt = vi.fn(
      async (_name: string, args: Record<string, unknown>) => ({
        data: { tenant_id: TENANT_ID, notification_id: args.p_notification_id },
        error: null,
      }),
    );
    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        if (table === "eve_audit_events") return { insert: insertAudit };
        if (table === "eve_notification_records")
          return storedRecord(TENANT_ID);
        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: completeAttempt,
    } as unknown as AdminSupabaseClient;
    const envelope = prepareEveNotificationEnvelope({ finding, now: NOW });
    const recordId = "44444444-4444-4444-8444-444444444444";

    await deliverEveNotificationRecord({
      config: {
        ...createEveNotificationChannelDefaults({
          policyVersion: 7,
          tenantId: TENANT_ID,
        })[1]!,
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
          secondsLeft: 3_600,
          measuredFromMs: performance.now(),
        },
      },
      supabaseAdmin,
      dependencies: {
        fetchDiscord: vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ id: "provider-message" }), {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
        ),
      },
    });

    expect(insertAudit).toHaveBeenCalledTimes(2);
    for (const [auditRow] of insertAudit.mock.calls) {
      expect(auditRow).toEqual(
        expect.objectContaining({
          run_id: null,
          target: expect.stringMatching(/^notification:/u),
        }),
      );
    }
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
              return storedRecord(tenantId);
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

  it("item 5: a record whose time left was never answered is not sent and not completed", async () => {
    const run = discordDelivery();

    await expect(run.deliver()).rejects.toThrow("delivery window");
    expect(run.fetchDiscord).not.toHaveBeenCalled();
    expect(run.rpc).not.toHaveBeenCalled();
  });
});

describe("Eve operator notifications by email go through the mail gateway", () => {
  const recordId = "66666666-6666-4666-8666-666666666666";
  const profileId = "77777777-7777-4777-8777-777777777777";
  const key = `eve-notification/${"c".repeat(64)}`;
  const sender = {
    apiKey: "re_test_key",
    fromEmail: "ops@example.test",
    fromName: "Operations",
    replyToEmail: null,
  };
  const recipient = {
    tenantId: TENANT_ID,
    profileId,
    email: "admin@example.test",
    displayName: "Administrator",
    role: "tenant_admin" as const,
    enabled: true,
    optedOut: false,
  };

  function harness(
    suppressions: Array<{ suppression_type: string }> = [],
    options: {
      donor?: Record<string, unknown>;
      suppressionsFail?: boolean;
    } = {},
  ) {
    const logs: Array<Record<string, unknown>> = [];
    let clock = new Date(NOW);
    const world = { logs, gift: () => undefined, now: () => clock };
    const query = (result: unknown) => {
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn(() => chain);
      chain.eq = vi.fn(() => chain);
      chain.ilike = vi.fn(() => chain);
      chain.limit = vi.fn(() => {
        const settled = Promise.resolve(result);
        return {
          maybeSingle: vi.fn(() => settled),
          then: settled.then.bind(settled),
        };
      });
      return chain;
    };
    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        if (table === "donors")
          return query({ data: options.donor ?? null, error: null });
        if (table === "email_suppressions")
          return query(
            options.suppressionsFail
              ? { data: null, error: { message: "read failed" } }
              : { data: suppressions, error: null },
          );
        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn(
        async (name: string, args: Record<string, unknown>) =>
          (await mailRpc(world, name, args)) ?? {
            data: null,
            error: { code: "42883", message: name },
          },
      ),
    } as unknown as AdminSupabaseClient;
    const record = {
      id: recordId,
      tenantId: TENANT_ID,
      channel: "email" as const,
      destinationClass: `platform-owner:${profileId}`,
      envelope: prepareEveNotificationEnvelope({ finding, now: NOW }),
      dedupeKey: "c".repeat(64),
      idempotencyKey: key,
      status: "sending" as const,
      attemptCount: 0,
      nextAttemptAt: NOW,
      deliveryExpiresAt: "2026-07-18T15:30:00.000Z",
      leaseToken: "88888888-8888-4888-8888-888888888888",
    };
    return {
      logs,
      advance: (minutes: number) => {
        clock = new Date(clock.getTime() + minutes * 60_000);
      },
      send: (sendEmail: ReturnType<typeof vi.fn>) =>
        sendEveNotificationEmail({
          record,
          recipient,
          send: sendEmail as never,
          sender,
          supabaseAdmin,
          now: () => clock,
        }),
    };
  }

  it("opens one delivery record for the notification and its recipient's profile, under the notification's key, before the call", async () => {
    const mail = harness();
    const sendEmail = vi.fn(async () => {
      expect(mail.logs).toEqual([
        expect.objectContaining({ status: "submitting" }),
      ]);
      return {
        success: true,
        messageId: "msg_notice",
        correlationId: "corr",
        recipientCount: 1,
      };
    });

    const outcome = await mail.send(sendEmail);

    expect(outcome).toMatchObject({ success: true, messageId: "msg_notice" });
    expect(sendEmail).toHaveBeenCalledWith(
      "re_test_key",
      expect.objectContaining({
        to: { email: "admin@example.test", name: "Administrator" },
        idempotencyKey: key,
      }),
    );
    expect(mail.logs).toEqual([
      expect.objectContaining({
        purpose: "operator_notification",
        source_kind: "operator_notification",
        source_id: recordId,
        recipient_kind: "profile",
        recipient_id: profileId,
        idempotency_key: key,
        status: "sent",
      }),
    ]);
    expect(JSON.stringify(mail.logs)).not.toContain("admin@example.test");
  });

  it("does not mail an address the organization has suppressed, and records why", async () => {
    const mail = harness([{ suppression_type: "bounce" }]);
    const sendEmail = vi.fn();

    const outcome = await mail.send(sendEmail);

    expect(sendEmail).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      success: false,
      retryable: false,
      suppressed: true,
      responseClass: "consent_suppressed",
      errorCode: "suppressed",
    });
    expect(mail.logs).toEqual([
      expect.objectContaining({
        purpose: "operator_notification",
        status: "suppressed",
        error_code: "suppressed",
      }),
    ]);
  });

  it("mails an administrator although a donor record at that address asked for no contact and opted out of email, and the address carries a marketing opt-out: a notification refuses only on a hard suppression", async () => {
    const mail = harness([{ suppression_type: "unsubscribe" }], {
      donor: { do_not_contact: true, do_not_email: true },
    });
    const sendEmail = vi.fn(async () => ({
      success: true,
      messageId: "msg_notice",
      correlationId: "corr",
      recipientCount: 1,
    }));

    const outcome = await mail.send(sendEmail);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ success: true, messageId: "msg_notice" });
    expect(mail.logs).toEqual([
      expect.objectContaining({ status: "sent", error_code: null }),
    ]);
  });

  it.each(["spam", "manual"])(
    "does not mail an address with a %s suppression",
    async (type) => {
      const mail = harness([{ suppression_type: type }]);
      const sendEmail = vi.fn();

      const outcome = await mail.send(sendEmail);

      expect(sendEmail).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({
        suppressed: true,
        errorCode: "suppressed",
      });
    },
  );

  it("a consent read that fails makes no call, opens no record, and the outcome says the consent could not be read", async () => {
    const mail = harness([], { suppressionsFail: true });
    const sendEmail = vi.fn();

    const outcome = await mail.send(sendEmail);

    expect(sendEmail).not.toHaveBeenCalled();
    expect(mail.logs).toEqual([]);
    expect(outcome).toMatchObject({
      success: false,
      retryable: true,
      responseClass: "consent_unavailable",
      errorCode: "consent_read_failed",
    });
    expect(outcome).not.toHaveProperty("waitSeconds");
  });

  it("a call with no answer is retried as the claim's take-up: the retry waits past the claim's ten minutes and calls once more under the same key", async () => {
    const mail = harness();
    const sendEmail = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        correlationId: "corr",
        recipientCount: 1,
        errors: [{ code: "unknown", message: "Resend request timed out" }],
      })
      .mockResolvedValueOnce({
        success: true,
        messageId: "msg_retry",
        correlationId: "corr",
        recipientCount: 1,
      });

    const first = await mail.send(sendEmail);
    expect(first).toMatchObject({
      success: false,
      retryable: true,
      responseClass: "provider_unanswered",
    });
    const attempt = resolveEveNotificationAttemptState({
      attemptCount: 0,
      maxAttempts: 3,
      outcome: first,
      retryBaseSeconds: 60,
    });
    expect(attempt.status).toBe("retryable_failed");
    expect(attempt.retryDelaySeconds).toBeGreaterThan(10 * 60);

    mail.advance(11);
    const second = await mail.send(sendEmail);

    expect(second).toMatchObject({ success: true, messageId: "msg_retry" });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail.mock.calls[1]![1]).toMatchObject({ idempotencyKey: key });
    expect(mail.logs).toEqual([
      expect.objectContaining({ status: "sent", retry_count: 1 }),
    ]);
  });
});

describe("Eve operator notifications by email wait out the mail claim's window", () => {
  const profileId = "77777777-7777-4777-8777-777777777777";
  const lease = "88888888-8888-4888-8888-888888888888";
  const earlier = "99999999-9999-4999-8999-999999999999";
  const later = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const unansweredOnce = () =>
    vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        correlationId: "corr",
        recipientCount: 1,
        errors: [{ code: "unknown", message: "Resend request timed out" }],
      })
      .mockResolvedValueOnce({
        success: true,
        messageId: "msg_retry",
        correlationId: "corr",
        recipientCount: 1,
      });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function sweep() {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    const sealed = encryptResendApiKey("re_test_key");
    const logs: Array<Record<string, unknown>> = [];
    let clock = new Date(NOW);
    const world = { logs, gift: () => undefined, now: () => clock };
    const attempts: Array<[string, Record<string, unknown>]> = [];
    const answers: Record<
      string,
      (calls: Array<[string, unknown[]]>) => unknown
    > = {
      profiles: () => [
        {
          id: profileId,
          email: "admin@example.test",
          display_name: "Administrator",
          full_name: null,
        },
      ],
      eve_notification_recipient_configs: (calls) =>
        calls.some(([method, args]) => method === "range" && args[0] === 0)
          ? [{ profile_id: profileId, enabled: true, opted_out: false }]
          : [],
      tenant_email_settings: () => ({
        is_connected: true,
        default_from_email: "ops@example.test",
        default_from_name: "Operations",
        reply_to_email: null,
        resend_api_key_encrypted: sealed,
      }),
      email_suppressions: () => [],
    };
    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        const calls: Array<[string, unknown[]]> = [];
        const answer = () => ({
          data: answers[table]?.(calls) ?? null,
          error: null,
        });
        const chain: object = new Proxy(
          {},
          {
            get: (_target, name) => {
              if (name === "then")
                return (resolve: (value: unknown) => void) => resolve(answer());
              return (...args: unknown[]) => {
                calls.push([String(name), args]);
                return name === "maybeSingle" || name === "single"
                  ? Promise.resolve(answer())
                  : chain;
              };
            },
          },
        );
        return chain;
      }),
      rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
        if (name === "tenant_member_profiles")
          return {
            data:
              args.p_after_membership_id === null
                ? [
                    {
                      membership_id: "membership-1",
                      user_id: "user-1",
                      profile_id: profileId,
                      role: "staff",
                      staff_role: null,
                      is_tenant_admin: true,
                      is_live: true,
                    },
                  ]
                : [],
            error: null,
          };
        if (name.endsWith("_eve_notification_attempt")) {
          attempts.push([name, args]);
          return {
            data: {
              tenant_id: TENANT_ID,
              notification_id: args.p_notification_id,
            },
            error: null,
          };
        }
        return (
          (await mailRpc(world, name, args)) ?? {
            data: null,
            error: { code: "42883", message: name },
          }
        );
      }),
    } as unknown as AdminSupabaseClient;
    const record = (id: string, letter: string, attemptCount = 0) => ({
      id,
      tenantId: TENANT_ID,
      channel: "email" as const,
      destinationClass: `platform-owner:${profileId}`,
      recipientProfileId: profileId,
      envelope: prepareEveNotificationEnvelope({ finding, now: NOW }),
      dedupeKey: letter.repeat(64),
      idempotencyKey: `eve-notification/${letter.repeat(64)}`,
      status: "sending" as const,
      attemptCount,
      nextAttemptAt: NOW,
      deliveryExpiresAt: "2026-07-19T09:30:00.000Z",
      leaseToken: lease,
      deliveryWindow: {
        secondsLeft: 86_400,
        measuredFromMs: performance.now(),
      },
    });
    const deliver = (
      target: ReturnType<typeof record>,
      sendEmail: ReturnType<typeof vi.fn>,
    ) => {
      const dependencies = {
        sendEmail: sendEmail as never,
        now: () => clock,
      };
      return deliverEveNotificationRecord({
        config: {
          ...createEveNotificationChannelDefaults({
            policyVersion: 7,
            tenantId: TENANT_ID,
          })[0]!,
          enabled: true,
          paused: false,
          maxAttempts: 2,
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
        record: target,
        supabaseAdmin,
        dependencies,
      });
    };
    return {
      attempts,
      record,
      deliver,
      at: () => clock,
      advance: (minutes: number) => {
        clock = new Date(clock.getTime() + minutes * 60_000);
      },
      set: (at: Date) => {
        clock = at;
      },
    };
  }

  it("a sweep whose earlier sends take two minutes: an unanswered call waits past the claim's ten minutes from when it ended, as a delay the database applies when the attempt completes, so the next sweep calls once more under the same key and delivers on the second of two attempts", async () => {
    const run = sweep();
    const slow = vi.fn(async () => {
      run.advance(2);
      return {
        success: true,
        messageId: "msg_earlier",
        correlationId: "corr",
        recipientCount: 1,
      };
    });
    const unanswered = unansweredOnce();

    await run.deliver(run.record(earlier, "d"), slow);
    await run.deliver(run.record(later, "e"), unanswered);

    const first = run.attempts.find(
      ([, args]) => args.p_notification_id === later,
    )![1];
    expect(first).toMatchObject({
      p_status: "retryable_failed",
      p_provider_response_class: "provider_unanswered",
    });
    expect(first).not.toHaveProperty("p_next_attempt_at");
    expect(Number(first.p_retry_delay_seconds)).toBeGreaterThan(10 * 60);

    run.advance(Number(first.p_retry_delay_seconds) / 60);
    await run.deliver(run.record(later, "e", 1), unanswered);

    expect(unanswered).toHaveBeenCalledTimes(2);
    expect(unanswered.mock.calls[1]![1]).toMatchObject({
      idempotencyKey: `eve-notification/${"e".repeat(64)}`,
    });
    expect(
      run.attempts
        .filter(([, args]) => args.p_notification_id === later)
        .map(([name, args]) => [name, args.p_status]),
    ).toEqual([
      ["complete_eve_notification_attempt", "retryable_failed"],
      ["complete_eve_notification_attempt", "delivered"],
    ]);
  });

  it("an attempt the claim refuses because the earlier call is still inside its window makes no call and is put back past the window without counting, and the attempt after it calls once more and delivers", async () => {
    const run = sweep();
    const unanswered = unansweredOnce();

    await run.deliver(run.record(later, "e"), unanswered);
    run.advance(5);
    await run.deliver(run.record(later, "e", 1), unanswered);

    expect(unanswered).toHaveBeenCalledTimes(1);
    expect(run.attempts.map(([name, args]) => [name, args.p_status])).toEqual([
      ["complete_eve_notification_attempt", "retryable_failed"],
      ["defer_eve_notification_attempt", undefined],
    ]);
    const deferred = run.attempts[1]![1];
    expect(deferred).toEqual({
      p_notification_id: later,
      p_lease_token: lease,
      p_delay_seconds: expect.any(Number),
      p_provider_response_class: "provider_call_in_window",
    });
    expect(Number.isInteger(deferred.p_delay_seconds)).toBe(true);
    expect(
      run.at().getTime() + Number(deferred.p_delay_seconds) * 1_000,
    ).toBeGreaterThan(Date.parse(NOW) + 10 * 60_000);

    run.advance(Number(deferred.p_delay_seconds) / 60);
    await run.deliver(run.record(later, "e", 1), unanswered);

    expect(unanswered).toHaveBeenCalledTimes(2);
    expect(run.attempts.at(-1)).toEqual([
      "complete_eve_notification_attempt",
      expect.objectContaining({ p_status: "delivered" }),
    ]);
  });
});
