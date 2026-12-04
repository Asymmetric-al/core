import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock, readTenantEmailSettingsMock, decryptResendApiKeyMock } =
  vi.hoisted(() => ({
    sendEmailMock: vi.fn(),
    readTenantEmailSettingsMock: vi.fn(),
    decryptResendApiKeyMock: vi.fn(() => "re_decrypted"),
  }));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));
vi.mock("../../../../../packages/api/src/email/settings-store", () => ({
  readTenantEmailSettings: readTenantEmailSettingsMock,
}));
vi.mock("../../../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: decryptResendApiKeyMock,
}));
vi.mock("@asym/lib/audit/logger", () => ({
  logSystemAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

import {
  DONATION_ID,
  TENANT_ID,
  freshState,
  stub,
  type Row,
  type State,
} from "./contribution-receipt-stub";
import {
  applyContributionCorrection,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeSessionClient(
  state: State,
  hooks: {
    timestamps?: string[];
    onAdjustmentSelect?: (
      callIndex: number,
      rows: Row[],
    ) => Promise<void> | void;
    onBeforeReceiptClaim?: () => Promise<void> | void;
    onAfterReceiptClaim?: () => Promise<void> | void;
    onConsentRead?: () => Promise<void> | void;
  } = {},
): AdminSupabaseClient {
  let adjustmentSelects = 0;
  const base = stub(state);
  return {
    async rpc(fn: string, args: unknown) {
      if (fn === "claim_correction_receipt_snapshot") {
        await hooks.onBeforeReceiptClaim?.();
      }
      const res = await (
        base as unknown as {
          rpc: (
            name: string,
            params: unknown,
          ) => Promise<{ data: unknown; error: unknown }>;
        }
      ).rpc(fn, args);
      if (fn === "claim_correction_receipt_snapshot" && !res.error) {
        await hooks.onAfterReceiptClaim?.();
      }
      if (
        fn === "apply_contribution_adjustment_locked" &&
        !res.error &&
        hooks.timestamps &&
        hooks.timestamps.length > 0
      ) {
        const createdAt = hooks.timestamps.shift()!;
        const inserted = state.adjustments.at(-1);
        if (inserted) inserted.created_at = createdAt;
      }
      return res;
    },
    from(table: string) {
      const builder = (
        base as unknown as { from: (t: string) => unknown }
      ).from(table) as Record<string, (...args: unknown[]) => unknown>;
      let op: "select" | "insert" | "update" = "select";
      let byIdempotencyKey = false;
      const origInsert = builder.insert;
      const origUpdate = builder.update;
      const origEq = builder.eq;
      const origThen = builder.then;

      builder.insert = (...args: unknown[]) => {
        op = "insert";
        return origInsert.apply(builder, args);
      };
      builder.update = (...args: unknown[]) => {
        op = "update";
        return origUpdate.apply(builder, args);
      };
      builder.eq = (...args: unknown[]) => {
        if (args[0] === "idempotency_key") byIdempotencyKey = true;
        return origEq.apply(builder, args);
      };
      builder.then = (
        onFulfilled: (value: { data: unknown; error: unknown }) => unknown,
      ) =>
        origThen.call(
          builder,
          async (result: { data: unknown; error: unknown }) => {
            if (
              table === "contribution_adjustments" &&
              op === "insert" &&
              !result.error &&
              hooks.timestamps &&
              hooks.timestamps.length > 0
            ) {
              const createdAt = hooks.timestamps.shift()!;
              const inserted = state.adjustments.at(-1);
              if (inserted) inserted.created_at = createdAt;
            }
            if (table === "email_suppressions" && op === "select") {
              await hooks.onConsentRead?.();
            }
            if (
              table === "contribution_adjustments" &&
              op === "select" &&
              !byIdempotencyKey
            ) {
              adjustmentSelects += 1;
              await hooks.onAdjustmentSelect?.(
                adjustmentSelects,
                Array.isArray(result.data) ? (result.data as Row[]) : [],
              );
            }
            return onFulfilled(result);
          },
        );
      return builder;
    },
  } as unknown as AdminSupabaseClient;
}

beforeEach(() => {
  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValue({
    success: true,
    messageId: "msg-1",
    correlationId: "corr-1",
    recipientCount: 1,
    retryCount: 0,
    errors: [],
  });
  readTenantEmailSettingsMock.mockReset();
  readTenantEmailSettingsMock.mockResolvedValue({
    is_connected: true,
    resend_api_key_encrypted: "enc",
    default_from_email: "receipts@example.org",
    default_from_name: "Example Mission",
    reply_to_email: null,
  });
});

describe("AL-2681 #2857 item 23: superseded correction sends no stale receipt", () => {
  it("two sessions (S1 $250->$200 paused after loading $200, S2 $200->$180 commits 100µs later and mails $180): only $180 is mailed and S1 reports superseded", async () => {
    const state = freshState(true);
    const s1LoadedAfter = deferred();
    const s2Finished = deferred();

    const timestamps = [
      "2026-06-01T10:00:00.000100+00:00",
      "2026-06-01T10:00:00.000200+00:00",
    ];
    let pausedOnce = false;
    const client1 = makeSessionClient(state, {
      timestamps,
      onAdjustmentSelect: async (_callIndex, rows) => {
        if (!pausedOnce && rows.length === 1) {
          pausedOnce = true;
          s1LoadedAfter.resolve();
          await s2Finished.promise;
        }
      },
    });
    const client2 = makeSessionClient(state, { timestamps });

    const { revision: rev0 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const s1Promise = applyContributionCorrection({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev0,
      idempotencyKey: "key-item23-s1",
    });

    await s1LoadedAfter.promise;

    const { revision: rev1 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    expect(rev1).not.toBe(rev0);

    const s2Result = await applyContributionCorrection({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "second correction",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev1,
      idempotencyKey: "key-item23-s2",
    });

    expect(s2Result.receiptOutcome).toMatchObject({ status: "emailed" });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).toContain("180.00");

    s2Finished.resolve();
    const s1Result = await s1Promise;

    expect(s1Result.receiptOutcome).toMatchObject({
      status: "superseded",
      snapshotId: null,
    });
    expect(s1Result.receiptOutcome?.reason).toMatch(
      /newer correction has replaced this one/i,
    );
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).toContain("180.00");
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).not.toContain("200.00");
    expect(state.snapshots).toHaveLength(1);
  });

  it("two sessions where S2 commits right before S1 enters the atomic receipt claim: S1 sends no mail and reports superseded", async () => {
    const state = freshState(true);
    const s1ReadyToClaim = deferred();
    const s2Finished = deferred();

    const timestamps = [
      "2026-06-01T10:00:00.000100+00:00",
      "2026-06-01T10:00:00.000200+00:00",
    ];
    const client1 = makeSessionClient(state, {
      timestamps,
      onBeforeReceiptClaim: async () => {
        s1ReadyToClaim.resolve();
        await s2Finished.promise;
      },
    });
    const client2 = makeSessionClient(state, { timestamps });

    const { revision: rev0 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const s1Promise = applyContributionCorrection({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev0,
      idempotencyKey: "key-item23-postsnap-s1",
    });

    await s1ReadyToClaim.promise;

    const { revision: rev1 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    const s2Result = await applyContributionCorrection({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "second correction",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev1,
      idempotencyKey: "key-item23-postsnap-s2",
    });
    expect(s2Result.receiptOutcome).toMatchObject({ status: "emailed" });

    s2Finished.resolve();
    const s1Result = await s1Promise;

    expect(s1Result.receiptOutcome).toMatchObject({
      status: "superseded",
      snapshotId: null,
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).toContain("180.00");
  });

  it("compares full stored timestamps down to microseconds on replay too (same millisecond, different microseconds)", async () => {
    const state = { ...freshState(true), failSnapshotInserts: 1 };
    const timestamps = [
      "2026-06-01T10:00:00.000100+00:00",
      "2026-06-01T10:00:00.000200+00:00",
    ];
    const client = makeSessionClient(state, { timestamps });

    await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 20_000, receiptDelivery: { choice: "pdf" } },
      reason: "first",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-micro-1",
    }).catch(() => undefined);

    await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 18_000, receiptDelivery: { choice: "pdf" } },
      reason: "second",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-micro-2",
    });

    const replay = await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 20_000, receiptDelivery: { choice: "pdf" } },
      reason: "first",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-micro-1",
    });

    expect(replay.idempotentReplay).toBe(true);
    expect(replay.receiptOutcome).toMatchObject({
      status: "superseded",
      snapshotId: null,
    });
    expect(state.snapshots).toHaveLength(1);
  });

  it("leaves a single correction and same-key replay unchanged", async () => {
    const state = freshState(true);
    const client = makeSessionClient(state);

    const first = await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 20_000, receiptDelivery: { choice: "email" } },
      reason: "single correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-single",
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.receiptOutcome).toMatchObject({ status: "emailed" });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);

    const replay = await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 20_000, receiptDelivery: { choice: "email" } },
      reason: "single correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-single",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.receiptOutcome).toMatchObject({
      status: "emailed",
      snapshotId: first.receiptOutcome?.snapshotId,
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("R6: equal-timestamp adjustments let at most one correction mail via claim_correction_receipt_snapshot RPC", async () => {
    const state = freshState(true);
    const sameTs = "2026-06-01T10:00:00.000000+00:00";
    const seedClient = makeSessionClient(state, {
      timestamps: [sameTs, sameTs],
    });

    await applyContributionCorrection({
      supabaseAdmin: seedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "defer", deferReason: "Hold first" },
      },
      reason: "first equal-ts",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-eq-1",
    });

    await applyContributionCorrection({
      supabaseAdmin: seedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "defer", deferReason: "Hold second" },
      },
      reason: "second equal-ts",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-eq-2",
    });

    const rpcCalls: string[] = [];
    const base = stub(state);
    const trackedClient = {
      from: (table: string) =>
        (base as unknown as { from: (t: string) => unknown }).from(table),
      rpc: (fn: string, args: unknown) => {
        rpcCalls.push(fn);
        return (
          base as unknown as {
            rpc?: (name: string, params: unknown) => unknown;
          }
        ).rpc?.(fn, args);
      },
    } as unknown as AdminSupabaseClient;

    const firstReplay = await applyContributionCorrection({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 20_000, receiptDelivery: { choice: "email" } },
      reason: "first equal-ts",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-eq-1",
    });

    const secondReplay = await applyContributionCorrection({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 18_000, receiptDelivery: { choice: "email" } },
      reason: "second equal-ts",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-eq-2",
    });

    expect(rpcCalls).toContain("claim_correction_receipt_snapshot");
    const statuses = [
      firstReplay.receiptOutcome?.status,
      secondReplay.receiptOutcome?.status,
    ].sort();
    expect(statuses).toEqual(["emailed", "superseded"]);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(state.snapshots).toHaveLength(1);
  });

  it("A7: S1 claims A1, S2 commits A2, claims and sends $180, then S1 tries to send A1 -> S1 aborts superseded and never mails $200", async () => {
    const state = freshState(true);
    const s1Claimed = deferred();
    const s2Sent = deferred();

    const timestamps = [
      "2026-06-01T10:00:00.000100+00:00",
      "2026-06-01T10:00:00.000200+00:00",
    ];
    let pausedAfterClaim = false;
    const client1 = makeSessionClient(state, {
      timestamps,
      onAfterReceiptClaim: async () => {
        if (!pausedAfterClaim) {
          pausedAfterClaim = true;
          s1Claimed.resolve();
          await s2Sent.promise;
        }
      },
    });
    const client2 = makeSessionClient(state, { timestamps });

    const { revision: rev0 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const s1Promise = applyContributionCorrection({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev0,
      idempotencyKey: "key-a7-s1",
    });

    await s1Claimed.promise;

    const { revision: rev1 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    const s2Result = await applyContributionCorrection({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "second correction",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev1,
      idempotencyKey: "key-a7-s2",
    });
    expect(s2Result.receiptOutcome).toMatchObject({ status: "emailed" });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).toContain("180.00");

    s2Sent.resolve();
    const s1Result = await s1Promise;

    expect(s1Result.receiptOutcome).toMatchObject({
      status: "superseded",
      snapshotId: null,
    });
    expect(s1Result.receiptOutcome?.reason).toMatch(
      /newer correction has replaced this one/i,
    );
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).not.toContain("200.00");
  });

  it("F4: S2 commits and sends $180 while S1 reads consent for $200: S1 opens no delivery record, answers superseded and never mails $200", async () => {
    const state = freshState(true);
    const s1InConsent = deferred();
    const s2Sent = deferred();

    const timestamps = [
      "2026-06-01T10:00:00.000100+00:00",
      "2026-06-01T10:00:00.000200+00:00",
    ];
    let pausedInConsent = false;
    const client1 = makeSessionClient(state, {
      timestamps,
      onConsentRead: async () => {
        if (!pausedInConsent) {
          pausedInConsent = true;
          s1InConsent.resolve();
          await s2Sent.promise;
        }
      },
    });
    const client2 = makeSessionClient(state, { timestamps });

    const { revision: rev0 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const s1Promise = applyContributionCorrection({
      supabaseAdmin: client1,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev0,
      idempotencyKey: "key-f4-s1",
    });

    await s1InConsent.promise;
    expect(state.emailSendLogs).toHaveLength(0);

    const { revision: rev1 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    const s2Result = await applyContributionCorrection({
      supabaseAdmin: client2,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "second correction",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev1,
      idempotencyKey: "key-f4-s2",
    });
    expect(s2Result.receiptOutcome).toMatchObject({ status: "emailed" });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(state.emailSendLogs).toHaveLength(1);

    s2Sent.resolve();
    const s1Result = await s1Promise;

    expect(s1Result.receiptOutcome).toMatchObject({
      status: "superseded",
      snapshotId: null,
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendEmailMock.mock.calls[0])).toContain("180.00");
    expect(JSON.stringify(sendEmailMock.mock.calls)).not.toContain("200.00");
    expect(state.emailSendLogs).toHaveLength(1);
  });

  it("K7: when send-time receipt recheck throws before mail dispatch, replay keeps the original receipt snapshot and provider key", async () => {
    const state = freshState(true);
    const baseClient = makeSessionClient(state);
    let checkCalls = 0;
    const releasedSnapshotIds: string[] = [];
    const client = {
      from: (table: string) => baseClient.from(table),
      rpc: async (name: string, args: Record<string, unknown> = {}) => {
        if (name === "check_correction_receipt_claim_current") {
          checkCalls += 1;
          if (checkCalls === 1) {
            return { data: null, error: { message: "transient db error" } };
          }
        }
        if (name === "release_unstarted_receipt_snapshot_claim") {
          const snapId = String(args.p_snapshot_id ?? "");
          releasedSnapshotIds.push(snapId);
          const idx = state.snapshots.findIndex((s) => s.id === snapId);
          if (idx >= 0) {
            state.snapshots.splice(idx, 1);
            return { data: true, error: null };
          }
          return { data: false, error: null };
        }
        return (
          baseClient as unknown as {
            rpc: (
              fn: string,
              rpcArgs: Record<string, unknown>,
            ) => Promise<{ data: unknown; error: { message: string } | null }>;
          }
        ).rpc(name, args);
      },
    } as unknown as AdminSupabaseClient;

    await expect(
      applyContributionCorrection({
        supabaseAdmin: client,
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        payload: {
          amount: 20_000,
          receiptDelivery: { choice: "email" },
        },
        reason: "k7 correction",
        actorProfileId: "profile-1",
        sourceSurface: "contribution_hub",
        actorCapabilities: ["contributions.manage_receipts"],
        idempotencyKey: "key-k7-1",
      }),
    ).rejects.toThrow("transient db error");

    expect(sendEmailMock).toHaveBeenCalledTimes(0);
    expect(releasedSnapshotIds).toEqual([]);
    expect(state.snapshots).toHaveLength(1);
    const snapshot = state.snapshots[0]!;
    snapshot.created_at = new Date(Date.now() - 360_000).toISOString();

    const replay = await applyContributionCorrection({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "k7 correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-k7-1",
    });

    expect(replay.idempotentReplay).toBe(true);
    expect(replay.receiptOutcome).toMatchObject({ status: "emailed" });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(replay.receiptOutcome?.snapshotId).toBe(snapshot.id);
  });
});
