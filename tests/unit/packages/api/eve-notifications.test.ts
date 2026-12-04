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

  it("backs off retryable attempts and stops at the configured bound", () => {
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 0,
        maxAttempts: 3,
        now: new Date(NOW),
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 60,
      }),
    ).toEqual({
      nextAttemptAt: "2026-07-18T09:31:00.000Z",
      retryable: true,
      status: "retryable_failed",
    });
    expect(
      resolveEveNotificationAttemptState({
        attemptCount: 2,
        maxAttempts: 3,
        now: new Date(NOW),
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

  it("audits notification delivery without claiming a governance run", async () => {
    vi.stubEnv(
      "EVE_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/123/notification-test",
    );
    const insertAudit = vi.fn().mockResolvedValue({ error: null });
    const completeAttempt = vi.fn().mockResolvedValue({ error: null });
    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        if (table === "eve_audit_events") return { insert: insertAudit };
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
      now: new Date(NOW),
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
      now: new Date(NOW),
      outcome: first,
      retryBaseSeconds: 60,
    });
    expect(attempt.status).toBe("retryable_failed");
    expect(Date.parse(attempt.nextAttemptAt!)).toBeGreaterThan(
      Date.parse(NOW) + 10 * 60_000,
    );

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
