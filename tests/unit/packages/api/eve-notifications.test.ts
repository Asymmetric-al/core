import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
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
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { strictReadFetch } from "./admin/organization-funds-fixture";
import { mailRpc } from "./email/mail-gateway-emulation";
import {
  NOW,
  TENANT_ID,
  finding,
  governance,
  storedRecord,
} from "./eve-notification-test-fixture";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";

import type { MailWorld } from "./email/mail-gateway-emulation";
import type { sendEmail as sendNotification } from "@asym/email";
import type { Json } from "@asym/database/types";

function discordClient(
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

    const supabaseAdmin = discordClient(recordId, other, insertAudit, rpc);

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

    const supabaseAdmin = discordClient(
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
    suppressions: { suppression_type: string }[] = [],
    options: {
      donor?: { do_not_contact: boolean; do_not_email: boolean };
      suppressionsFail?: boolean;
    } = {},
  ) {
    const logs: MailWorld["logs"] = [];
    let clock = new Date(NOW);
    const world = { logs, gift: () => undefined, now: () => clock };

    const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/donors") {
        return Response.json(options.donor ? [options.donor] : []);
      }

      if (pathname === "/rest/v1/email_suppressions") {
        return options.suppressionsFail
          ? Response.json({ message: "read failed" }, { status: 400 })
          : Response.json(suppressions);
      }

      if (!pathname.startsWith("/rest/v1/rpc/")) {
        throw new Error(`Unexpected table: ${pathname}`);
      }

      const name = pathname.slice("/rest/v1/rpc/".length);

      const answer = await mailRpc(
        world,
        name,
        await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
      );

      if (!answer) {
        return Response.json({ code: "42883", message: name }, { status: 400 });
      }

      return answer.error
        ? Response.json(answer.error, { status: 400 })
        : Response.json(answer.data);
    });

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
      send: (sendEmail: typeof sendNotification) =>
        sendEveNotificationEmail({
          record,
          recipient,
          send: sendEmail,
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

    expect(sendEmail).toHaveBeenCalledOnce();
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
    const secondCall = sendEmail.mock.calls[1];
    assert.isDefined(secondCall);
    expect(secondCall[1]).toMatchObject({ idempotencyKey: key });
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
  const otherTenant = "22222222-2222-4222-8222-222222222222";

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

  function sweep(connected = [otherTenant, TENANT_ID]) {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));

    const readSettings = strictReadFetch({
      tenant_email_settings: [
        {
          tenant_id: otherTenant,
          is_connected: true,
          default_from_email: "ops@other.test",
          default_from_name: "Other operations",
          reply_to_email: null,
          resend_api_key_encrypted: encryptResendApiKey("re_other_key"),
        },
        {
          tenant_id: TENANT_ID,
          is_connected: true,
          default_from_email: "ops@example.test",
          default_from_name: "Operations",
          reply_to_email: null,
          resend_api_key_encrypted: encryptResendApiKey("re_test_key"),
        },
      ].filter((row) => connected.includes(row.tenant_id)),
    });

    const logs: MailWorld["logs"] = [];
    let clock = new Date(NOW);
    const world = { logs, gift: () => undefined, now: () => clock };
    const attempts: [string, Record<string, Json>][] = [];

    const answers = new Map<string, (params: URLSearchParams) => Json>([
      [
        "profiles",
        () => [
          {
            id: profileId,
            email: "admin.before@example.test",
            display_name: "Administrator",
            full_name: null,
          },
        ],
      ],
      [
        "eve_notification_recipient_configs",
        (params) =>
          params.get("offset") === "0"
            ? [{ profile_id: profileId, enabled: true, opted_out: false }]
            : [],
      ],
      ["email_suppressions", () => []],
    ]);

    const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);

      if (!pathname.startsWith("/rest/v1/rpc/")) {
        const table = pathname.replace("/rest/v1/", "");

        return table === "tenant_email_settings"
          ? await readSettings(input, init)
          : Response.json(answers.get(table)?.(searchParams) ?? null);
      }

      const name = pathname.slice("/rest/v1/rpc/".length);

      const args = await parsePostgrestJsonBody(
        init,
        z.record(z.string(), z.json()),
      );

      if (name === "tenant_member_profiles") {
        return Response.json(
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
        );
      }

      if (name === "tenant_login_emails") {
        const asksForAdministrator =
          args.p_tenant_id === TENANT_ID &&
          JSON.stringify(args.p_user_ids) === '["user-1"]';

        return Response.json(
          asksForAdministrator
            ? [{ user_id: "user-1", email: "admin@example.test" }]
            : [],
        );
      }

      if (name.endsWith("_eve_notification_attempt")) {
        attempts.push([name, args]);

        return Response.json({
          tenant_id: TENANT_ID,
          notification_id: args.p_notification_id,
        });
      }

      const answer = await mailRpc(world, name, args);

      if (!answer) {
        return Response.json({ code: "42883", message: name }, { status: 400 });
      }

      return answer.error
        ? Response.json(answer.error, { status: 400 })
        : Response.json(answer.data);
    });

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
        answeredAtMs: performance.now(),
        leaseSeconds: 120,
      },
    });

    const deliver = (
      target: ReturnType<typeof record>,
      sendEmail: typeof sendNotification,
    ) => {
      const dependencies = {
        sendEmail,
        now: () => clock,
      };

      const emailDefaults = createEveNotificationChannelDefaults({
        policyVersion: 7,
        tenantId: TENANT_ID,
      })[0];

      assert.isDefined(emailDefaults);

      return deliverEveNotificationRecord({
        config: {
          ...emailDefaults,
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

  it("sends with the record's own organization's key and sender while another organization is connected too", async () => {
    const run = sweep();

    const sendEmail = vi.fn(async () => ({
      success: true,
      messageId: "msg_own",
      correlationId: "corr",
      recipientCount: 1,
    }));

    await run.deliver(run.record(later, "e"), sendEmail);

    expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
      "re_test_key",
      expect.objectContaining({
        from: { email: "ops@example.test", name: "Operations" },
      }),
    );
  });

  it("sends nothing for an organization with no email settings while another organization is connected", async () => {
    const run = sweep([otherTenant]);
    const sendEmail = vi.fn();

    await run.deliver(run.record(later, "e"), sendEmail);

    expect(sendEmail).not.toHaveBeenCalled();
    expect(run.attempts).toEqual([
      [
        "complete_eve_notification_attempt",
        expect.objectContaining({
          p_status: "terminal_failed",
          p_error_code: "resend_unavailable",
        }),
      ],
    ]);
  });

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

    const firstAttempt = run.attempts.find(
      ([, args]) => args.p_notification_id === later,
    );

    assert.isDefined(firstAttempt);
    const first = firstAttempt[1];

    expect(first).toMatchObject({
      p_status: "retryable_failed",
      p_provider_response_class: "provider_unanswered",
    });
    expect(first).not.toHaveProperty("p_next_attempt_at");
    expect(Number(first.p_retry_delay_seconds)).toBeGreaterThan(10 * 60);

    run.advance(Number(first.p_retry_delay_seconds) / 60);
    await run.deliver(run.record(later, "e", 1), unanswered);

    expect(unanswered).toHaveBeenCalledTimes(2);
    const secondCall1 = unanswered.mock.calls[1];
    assert.isDefined(secondCall1);
    expect(secondCall1[1]).toMatchObject({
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

    expect(unanswered).toHaveBeenCalledOnce();
    expect(run.attempts.map(([name, args]) => [name, args.p_status])).toEqual([
      ["complete_eve_notification_attempt", "retryable_failed"],
      ["defer_eve_notification_attempt", undefined],
    ]);
    const attempt1 = run.attempts[1];
    assert.isDefined(attempt1);
    const deferred = attempt1[1];
    const delay: unknown = expect.any(Number);
    expect(deferred).toEqual({
      p_notification_id: later,
      p_lease_token: lease,
      p_delay_seconds: delay,
      p_provider_response_class: "provider_call_in_window",
    });
    expect(Number.isInteger(deferred.p_delay_seconds)).toBe(true);
    expect(
      run.at().getTime() + Number(deferred.p_delay_seconds) * 1000,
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
