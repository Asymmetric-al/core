import { afterAll, assert, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EveNotificationDeferralUnrecorded,
  EveNotificationDeliveredUnrecorded,
  EveNotificationReportRefusal,
} from "@asym/api/eve/notifications";
import { runEveNotificationSweep } from "../../packages/eve-runtime/src/notifications/sweep";

import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";
import type {
  EveNotificationChannelConfig,
  EveNotificationRecord,
} from "@asym/api/eve/notifications";

const mocks = vi.hoisted(() => ({
  claimDueRecords: vi.fn(),
  claimSessionOwnership: vi.fn(),
  completeAttempt: vi.fn(),
  deliverRecord: vi.fn(),
  getAdminClient: vi.fn(),
  loadWorkerContext: vi.fn(),
  loadGovernance:
    vi.fn<(args: unknown) => Promise<ReturnType<typeof governanceResult>>>(),
  resolveAttemptState: vi.fn(),
}));

vi.mock("@asym/api/eve/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/api/eve/notifications")>()),
  claimDueEveNotificationRecords: mocks.claimDueRecords,
  completeEveNotificationAttempt: mocks.completeAttempt,
  deliverEveNotificationRecord: mocks.deliverRecord,
  loadEveNotificationWorkerContext: mocks.loadWorkerContext,
  resolveEveNotificationAttemptState: mocks.resolveAttemptState,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.getAdminClient,
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-07-18T09:30:00.000Z");

const adminClient = {
  from(table: string) {
    if (table !== "eve_session_ownership") {
      throw new Error(`Unexpected table ${table}`);
    }

    return { insert: mocks.claimSessionOwnership };
  },
  rpc(name: string, args: unknown) {
    if (name !== "read_eve_governance_for_worker") {
      throw new Error(`Unexpected RPC ${name}`);
    }

    return mocks.loadGovernance(args);
  },
};

function governanceResult(snapshot: EveGovernanceSnapshot) {
  return {
    data: {
      release_enabled: snapshot.releaseEnabled,
      emergency_off: snapshot.emergencyOff,
      kill_switch_state: snapshot.killSwitchState,
      policy_status: snapshot.policyStatus,
      policy_summary: snapshot.policySummary ?? null,
      state_version: snapshot.stateVersion,
      updated_at: snapshot.updatedAt,
    },
    error: null,
  };
}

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
  updatedAt: NOW.toISOString(),
};

function notificationConfig(
  overrides: Partial<EveNotificationChannelConfig> = {},
): EveNotificationChannelConfig {
  return {
    tenantId: TENANT_ID,
    channel: "discord",
    enabled: true,
    paused: false,
    minimumSeverity: "high",
    richDetailEnabled: false,
    destinationKey: "discord:ops-primary",
    dedupeWindowSeconds: 3600,
    maxAttempts: 3,
    retryBaseSeconds: 60,
    policyVersion: 7,
    ...overrides,
  };
}

function notificationRecord(
  id: string,
  overrides: Partial<EveNotificationRecord> = {},
): EveNotificationRecord {
  return {
    id,
    tenantId: TENANT_ID,
    channel: "discord",
    destinationClass: "discord:ops-primary",
    envelope: {
      version: "eve-notification-v1",
      eventId: "44444444-4444-4444-8444-444444444444",
      eventType: "ci_failure",
      severity: "high",
      sourceKind: "engineering_monitor",
      sourceId: "monitor:ci_failure",
      targetId: "workflow:42",
      occurredAt: NOW.toISOString(),
      decisionSummary: "The current CI revision failed deterministic checks.",
      allowedDetails: {},
      policyVersion: 7,
      redactionVersion: "eve-notification-redaction-v1",
      expiresAt: "2026-07-18T10:30:00.000Z",
    },
    dedupeKey: id,
    idempotencyKey: `eve-notification/${id}`,
    status: "sending",
    attemptCount: 0,
    nextAttemptAt: NOW.toISOString(),
    deliveryExpiresAt: "2026-07-18T10:30:00.000Z",
    leaseToken: "55555555-5555-4555-8555-555555555555",
    ...overrides,
  };
}

describe("Eve notification runtime sweep", () => {
  beforeEach(() => {
    process.env.EVE_GITHUB_TENANT_ID = TENANT_ID;
    mocks.getAdminClient.mockReturnValue({ client: adminClient });
    mocks.claimSessionOwnership.mockResolvedValue({ error: null });
    mocks.completeAttempt.mockResolvedValue(undefined);
    mocks.deliverRecord.mockResolvedValue(undefined);
    mocks.loadGovernance.mockResolvedValue(governanceResult(governance));
    mocks.loadWorkerContext.mockResolvedValue({
      channelConfig: notificationConfig(),
    });
  });

  afterAll(() => {
    delete process.env.EVE_GITHUB_TENANT_ID;
  });

  it("reloads governance and channel controls for every delivery attempt", async () => {
    const records = [
      notificationRecord("22222222-2222-4222-8222-222222222222"),
      notificationRecord("33333333-3333-4333-8333-333333333333"),
    ];

    const pausedConfig = notificationConfig({ paused: true });
    const emergencyGovernance = { ...governance, emergencyOff: true };
    mocks.claimDueRecords.mockResolvedValue({
      records,
      failed: [],
      skipped: 0,
    });
    mocks.loadGovernance
      .mockResolvedValueOnce(governanceResult(governance))
      .mockResolvedValueOnce(governanceResult(emergencyGovernance));
    mocks.loadWorkerContext
      .mockResolvedValueOnce({ channelConfig: notificationConfig() })
      .mockResolvedValueOnce({ channelConfig: pausedConfig });

    await runEveNotificationSweep();

    expect(mocks.claimDueRecords).toHaveBeenCalledWith({
      limit: 50,
      supabaseAdmin: adminClient,
    });
    expect(mocks.loadGovernance).toHaveBeenCalledTimes(2);
    expect(mocks.loadWorkerContext).toHaveBeenCalledTimes(2);
    expect(mocks.deliverRecord).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        config: pausedConfig,
        governance: emergencyGovernance,
        record: records[1],
      }),
    );
  });

  it("serves each claimed record under the record's own organization, never the one EVE_GITHUB_TENANT_ID names", async () => {
    const other = "66666666-6666-4666-8666-666666666666";

    const record = notificationRecord("22222222-2222-4222-8222-222222222222", {
      tenantId: other,
    });

    const otherConfig = notificationConfig({ tenantId: other, maxAttempts: 5 });
    mocks.claimDueRecords.mockResolvedValue({
      records: [record],
      failed: [],
      skipped: 0,
    });
    mocks.loadWorkerContext.mockResolvedValue({ channelConfig: otherConfig });
    mocks.claimSessionOwnership.mockClear();
    mocks.loadWorkerContext.mockClear();
    mocks.deliverRecord.mockClear();

    await runEveNotificationSweep();

    expect(mocks.loadWorkerContext).toHaveBeenCalledWith({
      supabaseAdmin: adminClient,
      notificationId: record.id,
    });
    const identity: unknown = expect.objectContaining({ tenantId: other });

    expect(mocks.claimSessionOwnership).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: other,
        initiator_id: record.id,
        session_id: `notification:${record.id}:1`,
      }),
    );
    expect(mocks.deliverRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        config: otherConfig,
        identity,
        record,
      }),
    );
  });

  it("item 2: a claim the store could not make is counted in the sweep's result, and every record it did claim is served", async () => {
    const records = [
      notificationRecord("22222222-2222-4222-8222-222222222222"),
      notificationRecord("33333333-3333-4333-8333-333333333333"),
    ];

    mocks.claimDueRecords.mockResolvedValue({
      records,
      failed: [
        {
          notificationId: "77777777-7777-4777-8777-777777777777",
          reason: "connection reset",
        },
      ],
      skipped: 0,
    });
    mocks.deliverRecord.mockClear();

    await expect(runEveNotificationSweep()).resolves.toMatchObject({
      claimed: 2,
      completed: 2,
      failed: 1,
    });
    expect(mocks.deliverRecord).toHaveBeenCalledTimes(2);
  });

  it("late item 3: a sweep with failed claims leaves one warning an operator can find, with the count and the record ids and no reason; a sweep without failures stays quiet", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      mocks.claimDueRecords.mockResolvedValueOnce({
        records: [],
        failed: [
          {
            notificationId: "77777777-7777-4777-8777-777777777777",
            reason: "permission denied for something private",
          },
          {
            notificationId: "88888888-8888-4888-8888-888888888888",
            reason: "connection reset",
          },
        ],
        skipped: 0,
      });

      await runEveNotificationSweep();

      expect(warn).toHaveBeenCalledOnce();
      const warning = warn.mock.calls[0];
      assert.isDefined(warning);
      const line = String(warning[0]);
      expect(line).toContain("[eve/notifications]");
      expect(line).toContain("2");
      expect(line).toContain("77777777-7777-4777-8777-777777777777");
      expect(line).toContain("88888888-8888-4888-8888-888888888888");
      expect(line).not.toContain("permission denied");
      expect(line).not.toContain("connection reset");

      warn.mockClear();
      mocks.claimDueRecords.mockResolvedValueOnce({
        records: [],
        failed: [],
        skipped: 0,
      });
      await runEveNotificationSweep();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("late item 4: a claim refusal of the whole run ends the sweep with its cause, after the records already claimed are served", async () => {
    mocks.claimDueRecords.mockResolvedValueOnce({
      records: [notificationRecord("22222222-2222-4222-8222-222222222222")],
      failed: [],
      skipped: 0,
      refusal: "permission denied for function claim_eve_notification_record",
    });
    mocks.deliverRecord.mockClear();

    await expect(runEveNotificationSweep()).rejects.toThrow(
      "permission denied for function claim_eve_notification_record",
    );
    expect(mocks.deliverRecord).toHaveBeenCalledOnce();
  });

  it("AL-2681 late finding 6: a send the provider accepted but the store could not record is never marked for a retry, so it is not sent again; it counts as a failure of the sweep", async () => {
    const record = notificationRecord("22222222-2222-4222-8222-222222222222");
    mocks.claimDueRecords.mockResolvedValueOnce({
      records: [record],
      failed: [],
      skipped: 0,
    });
    mocks.deliverRecord.mockRejectedValueOnce(
      new EveNotificationDeliveredUnrecorded(),
    );
    mocks.resolveAttemptState.mockReturnValueOnce({
      retryDelaySeconds: 60,
      retryable: true,
      status: "retryable_failed",
    });
    mocks.completeAttempt.mockClear();

    await expect(runEveNotificationSweep()).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
    });
    expect(mocks.completeAttempt).not.toHaveBeenCalled();
  });

  it("stays off without EVE_GITHUB_TENANT_ID and claims nothing", async () => {
    delete process.env.EVE_GITHUB_TENANT_ID;
    mocks.claimDueRecords.mockClear();

    await expect(runEveNotificationSweep()).rejects.toThrow(
      "Eve notification tenant configuration is unavailable.",
    );
    expect(mocks.claimDueRecords).not.toHaveBeenCalled();
  });

  it("item 5: the sweep hands no clock of its own to the delivery", async () => {
    mocks.claimDueRecords.mockResolvedValue({
      records: [notificationRecord("22222222-2222-4222-8222-222222222222")],
      failed: [],
      skipped: 0,
    });
    mocks.deliverRecord.mockReset();
    mocks.deliverRecord.mockResolvedValue(undefined);

    await runEveNotificationSweep();

    expect(mocks.deliverRecord).toHaveBeenCalledOnce();
    const firstCall = mocks.deliverRecord.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).not.toHaveProperty("now");
  });

  it.each([
    {
      attemptCount: 0,
      expectedDelay: 60,
      expectedStatus: "retryable_failed",
    },
    {
      attemptCount: 2,
      expectedDelay: undefined,
      expectedStatus: "terminal_failed",
    },
  ])(
    "bounds runtime failures at attempt $attemptCount, with the retry a delay the database applies on its own clock",
    async ({ attemptCount, expectedDelay, expectedStatus }) => {
      const record = notificationRecord(
        "22222222-2222-4222-8222-222222222222",
        { attemptCount },
      );

      mocks.claimDueRecords.mockResolvedValue({
        records: [record],
        failed: [],
        skipped: 0,
      });
      mocks.deliverRecord.mockRejectedValue(
        new Error("persistent runtime failure"),
      );
      mocks.resolveAttemptState.mockReturnValue({
        retryDelaySeconds: expectedDelay,
        status: expectedStatus,
      });

      await runEveNotificationSweep();

      expect(mocks.resolveAttemptState).toHaveBeenCalledWith({
        attemptCount,
        maxAttempts: 3,
        outcome: { retryable: true, success: false },
        retryBaseSeconds: 60,
      });
      expect(mocks.completeAttempt).toHaveBeenCalledWith({
        errorCode: "notification_runtime_error",
        retryDelaySeconds: expectedDelay,
        providerResponseClass: "runtime_error",
        record,
        status: expectedStatus,
        supabaseAdmin: adminClient,
      });
    },
  );

  it("AL-2681 carry 10: a deferral that threw before committing does not consume a delivery attempt via runtime_error completion", async () => {
    const record = notificationRecord("22222222-2222-4222-8222-222222222222");
    mocks.claimDueRecords.mockResolvedValueOnce({
      records: [record],
      failed: [],
      skipped: 0,
    });
    mocks.deliverRecord.mockRejectedValueOnce(
      new EveNotificationDeferralUnrecorded(),
    );
    mocks.resolveAttemptState.mockReturnValueOnce({
      retryDelaySeconds: 60,
      retryable: true,
      status: "retryable_failed",
    });
    mocks.completeAttempt.mockClear();

    await expect(runEveNotificationSweep()).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
    });
    expect(mocks.completeAttempt).not.toHaveBeenCalled();
  });

  it("AL-2681 carry 10 Fix R1: a typed deferral refusal does not trigger a redundant runtime_error completion call", async () => {
    const record = notificationRecord("33333333-3333-4333-8333-333333333333");
    mocks.claimDueRecords.mockResolvedValueOnce({
      records: [record],
      failed: [],
      skipped: 0,
    });
    mocks.deliverRecord.mockRejectedValueOnce(
      new EveNotificationReportRefusal("stale_eve_notification_lease"),
    );
    mocks.resolveAttemptState.mockReturnValueOnce({
      retryDelaySeconds: 60,
      retryable: true,
      status: "retryable_failed",
    });
    mocks.completeAttempt.mockClear();

    await expect(runEveNotificationSweep()).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
    });
    expect(mocks.completeAttempt).not.toHaveBeenCalled();
  });
});
