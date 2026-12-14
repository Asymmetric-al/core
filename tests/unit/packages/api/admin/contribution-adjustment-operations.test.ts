import { describe, expect, it, vi } from "vitest";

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
  CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
  isStaleContributionErrorMessage,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { applyContributionCorrection } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { mailRpc } from "../email/mail-gateway-emulation";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "tenant-1";
const DONATION_ID = "donation-1";
const FUND_VALID = "11111111-1111-4111-8111-111111111111";
const FUND_OTHER = "22222222-2222-4222-8222-222222222222";

const donationRow = {
  id: DONATION_ID,
  tenant_id: TENANT_ID,
  donor_id: "donor-1",
  missionary_id: null,
  fund_id: null,
  amount: 25_000,
  currency: "usd",
  status: "completed",
  gift_date: "2026-05-01",
  refund_amount: 0,
  refunded_at: null,
  created_at: "2026-05-01T00:00:00.000Z",
  updated_at: "2026-05-01T00:00:00.000Z",
};

interface StubState {
  adjustments: Record<string, unknown>[];
  adjustmentsOutOfScope?: Record<string, unknown>[];
  donation?: Record<string, unknown>;
  insertCount: number;
  stagedGift?: Record<string, unknown> | null;
  donor?: Record<string, unknown> | null;
  policy?: Record<string, unknown> | null;
  snapshots?: Record<string, unknown>[];
  emailSendLogs?: Record<string, unknown>[];
  stagedGiftUpdates?: Record<string, unknown>[];
  suppressions?: Record<string, unknown>[];
  funds?: (
    | string
    | { id: string; name?: string | null; system_purpose?: string }
  )[];
  missionaries?: string[];
  afterApply?: (state: StubState) => void;
  interceptRpc?: (
    name: string,
    args: Record<string, unknown>,
    fallback: () => Promise<{
      data: unknown;
      error: { code?: string; message: string } | null;
    }>,
  ) => Promise<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
}

class QueryBuilder {
  private operation: "select" | "insert" = "select";
  private insertPayload: Record<string, unknown> | null = null;
  private updatePayload: Record<string, unknown> | null = null;
  private wantsSingle = false;
  private inValues: unknown[] = [];
  private ordinaryFundsOnly = false;
  private eqs: Record<string, unknown> = {};

  constructor(
    private readonly table: string,
    private readonly state: StubState,
  ) {}

  select() {
    return this;
  }

  insert(payload: Record<string, unknown>) {
    this.operation = "insert";
    this.insertPayload = payload;

    return this;
  }

  update(payload: Record<string, unknown>) {
    this.operation = "update";
    this.updatePayload = payload;

    return this;
  }

  eq(column: string, value: unknown) {
    this.eqs[column] = value;

    return this;
  }

  ilike() {
    return this;
  }

  or(_filters: string) {
    return this;
  }

  is(column: string, value: null) {
    this.ordinaryFundsOnly = column === "system_purpose" && value === null;

    return this;
  }

  in(_column: string, values: unknown[]) {
    this.inValues = values;

    return this;
  }

  order() {
    return this;
  }

  limit() {
    return this;
  }

  single() {
    this.wantsSingle = true;

    return this;
  }

  maybeSingle() {
    this.wantsSingle = true;

    return this;
  }

  private resolve(): {
    data: unknown;
    error: { code?: string; message: string } | null;
  } {
    if (this.table === "donations") {
      return { data: this.state.donation ?? donationRow, error: null };
    }

    if (this.table === "staged_gifts") {
      if (this.operation === "update") {
        const updates = (this.state.stagedGiftUpdates ??= []);
        updates.push(this.updatePayload ?? {});

        return { data: null, error: null };
      }

      return { data: this.state.stagedGift ?? null, error: null };
    }

    if (this.table === "donors") {
      return { data: this.state.donor ?? null, error: null };
    }

    if (this.table === "funds") {
      const valid = this.state.funds ?? [];

      const rows = this.inValues
        .map((id) => {
          const fund = valid.find((item) =>
            typeof item === "string" ? item === id : item.id === id,
          );

          if (
            !fund ||
            (this.ordinaryFundsOnly &&
              typeof fund !== "string" &&
              fund.system_purpose)
          ) {
            return null;
          }

          return typeof fund === "string"
            ? { id: fund, name: null }
            : { id: fund.id, name: fund.name ?? null };
        })
        .filter((row): row is { id: string; name: string | null } =>
          Boolean(row),
        );

      return { data: rows, error: null };
    }

    if (this.table === "missionaries") {
      const valid = this.state.missionaries ?? [];

      const rows = this.inValues
        .filter((id) => valid.includes(id as string))
        .map((id) => ({ id }));

      return { data: rows, error: null };
    }

    if (this.table === "contribution_operation_audit_events") {
      return { data: [], error: null };
    }

    if (this.table === "contribution_corrections") {
      return { data: [], error: null };
    }

    if (this.table === "contribution_receipt_delivery_policies") {
      return { data: this.state.policy ?? null, error: null };
    }

    if (this.table === "contribution_receipt_snapshots") {
      if (this.operation === "insert" && this.insertPayload) {
        const snapshots = (this.state.snapshots ??= []);

        const row = {
          id: `snap-${snapshots.length + 1}`,
          ...this.insertPayload,
        };

        snapshots.push(row);

        return { data: { id: row.id }, error: null };
      }

      return { data: null, error: null };
    }

    if (this.table === "email_suppressions") {
      return { data: this.state.suppressions ?? [], error: null };
    }

    if (this.table === "email_send_logs") {
      if (this.operation === "insert" && this.insertPayload) {
        const logs = (this.state.emailSendLogs ??= []);
        const key = this.insertPayload.idempotency_key;

        const duplicate =
          typeof key === "string" &&
          logs.some((row) => row.idempotency_key === key);

        if (duplicate) {
          return {
            data: null,
            error: { code: "23505", message: "duplicate idempotency key" },
          };
        }

        const row = {
          id: `send-log-${logs.length + 1}`,
          ...this.insertPayload,
        };

        logs.push(row);

        return { data: { id: row.id }, error: null };
      }

      return { data: [], error: null };
    }

    if (this.table === "contribution_adjustments") {
      if (this.operation === "insert") {
        const key = this.insertPayload?.idempotency_key;

        const duplicate =
          typeof key === "string" &&
          this.state.adjustments.some((row) => row.idempotency_key === key);

        if (duplicate) {
          return {
            data: null,
            error: { code: "23505", message: "duplicate idempotency key" },
          };
        }

        this.state.insertCount += 1;

        const row = {
          id: `adj-${this.state.insertCount}`,
          created_at: `2026-06-0${this.state.insertCount}T00:00:00.000Z`,
          ...this.insertPayload,
        };

        this.state.adjustments.push(row);

        return { data: { id: row.id }, error: null };
      }

      const key = this.eqs.idempotency_key;

      const rows =
        key === undefined
          ? this.state.adjustments
          : this.state.adjustments.filter((row) => row.idempotency_key === key);

      if (this.wantsSingle) {
        return { data: rows[0] ?? null, error: null };
      }

      return { data: rows, error: null };
    }

    return { data: null, error: null };
  }

  then<TResult>(
    onfulfilled: (value: {
      data: unknown;
      error: { code?: string; message: string } | null;
    }) => TResult,
  ): Promise<TResult> {
    return Promise.resolve(this.resolve()).then(onfulfilled);
  }
}

function createStub(state: StubState): AdminSupabaseClient {
  return {
    from(table: string) {
      if (table === "contribution_adjustments" && state.adjustmentsOutOfScope) {
        return strictTableClient({
          contribution_adjustments: [
            ...state.adjustmentsOutOfScope,
            ...state.adjustments,
          ],
        }).from(table);
      }

      return new QueryBuilder(table, state);
    },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      const runDefault = async (): Promise<{
        data: unknown;
        error: { code?: string; message: string } | null;
      }> => {
        const mail = await mailRpc(
          {
            logs: (state.emailSendLogs ??= []),
            gift: (tenantId, giftId) =>
              state.stagedGift &&
              state.stagedGift.tenant_id === tenantId &&
              state.stagedGift.id === giftId
                ? state.stagedGift
                : undefined,
            gate: (table, _operation, payload) => {
              if (table === "staged_gifts") {
                (state.stagedGiftUpdates ??= []).push(payload);
              }
            },
          },
          name,
          args,
        );

        if (mail) {
          return mail;
        }

        if (name === "apply_contribution_adjustment_locked") {
          const key = args.p_idempotency_key;

          const existing =
            typeof key === "string"
              ? state.adjustments.find((row) => row.idempotency_key === key)
              : undefined;

          if (existing) {
            return {
              data: [
                {
                  adjustment_id: existing.id,
                  reused: true,
                  existing_donation_id: existing.donation_id,
                  existing_adjustment_type: existing.adjustment_type,
                  existing_effective_values: existing.effective_values,
                  stored_receipt_decision: existing.receipt_decision,
                  decision_recorded: Boolean(args.p_correction_request_id),
                },
              ],
              error: null,
            };
          }

          state.insertCount += 1;

          const row = {
            id: `adj-${state.insertCount}`,
            tenant_id: args.p_tenant_id,
            donation_id: args.p_donation_id,
            adjustment_type: args.p_adjustment_type,
            status: "applied",
            effective_values: args.p_effective_values ?? {},
            receipt_decision: args.p_expected_receipt_decision,
            reason: args.p_reason,
            actor_profile_id: args.p_actor_profile_id ?? null,
            source_surface: args.p_source_surface,
            base_revision: args.p_base_revision,
            idempotency_key: args.p_idempotency_key ?? null,
            created_at: `2026-06-0${state.insertCount}T00:00:00.000Z`,
          };

          state.adjustments.push(row);
          state.afterApply?.(state);

          return {
            data: [
              {
                adjustment_id: row.id,
                reused: false,
                existing_donation_id: row.donation_id,
                existing_adjustment_type: row.adjustment_type,
                existing_effective_values: row.effective_values,
                stored_receipt_decision: row.receipt_decision,
                decision_recorded: Boolean(args.p_correction_request_id),
              },
            ],
            error: null,
          };
        }

        if (name === "check_correction_receipt_claim_current") {
          return { data: true, error: null };
        }

        if (name !== "claim_correction_receipt_snapshot") {
          return { data: null, error: null };
        }

        state.snapshots ??= [];

        const row = {
          id: `snap-${state.snapshots.length + 1}`,
          tenant_id: args.p_tenant_id,
          donation_id: args.p_donation_id,
          adjustment_id: args.p_adjustment_id ?? null,
          kind: args.p_kind,
          content: args.p_content ?? {},
          created_at: new Date().toISOString(),
        };

        state.snapshots.push(row);

        return {
          data: [
            {
              outcome: "proceed",
              snapshot_id: row.id,
              snapshot_created_at: row.created_at,
              snapshot_content: row.content,
              last_send_status: null,
              is_superseded: false,
            },
          ],
          error: null,
        };
      };

      if (state.interceptRpc) {
        return await state.interceptRpc(name, args, runDefault);
      }

      return await runDefault();
    },
  } as unknown as AdminSupabaseClient;
}

function baseInput(state: StubState) {
  return {
    supabaseAdmin: createStub(state),
    tenantId: TENANT_ID,
    contributionId: DONATION_ID,
    actionType: "amount_correction" as const,
    payload: { amount: 20_000 },
    reason: "data entry error",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub" as const,
  };
}

describe("applyContributionCorrection", () => {
  it("writes an adjustment record and never rewrites original donation truth", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    const result = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-1",
    });

    expect(state.adjustments).toHaveLength(1);
    expect(state.adjustments[0]).toMatchObject({
      adjustment_type: "amount_correction",
      status: "applied",
      effective_values: { amountCents: 20_000 },
      reason: "data entry error",
      actor_profile_id: "profile-1",
      source_surface: "contribution_hub",
      idempotency_key: "key-1",
    });
    expect(result.before.amount).toBe(25_000);
    expect(result.after.amount).toBe(20_000);
    expect(result.status).toBe("applied");
    expect(result.adjustmentId).toBe("adj-1");
    expect(result.idempotentReplay).toBe(false);
  });

  it("rejects stale saves with a clear recovery path and writes nothing", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        expectedRevision: "stale-revision",
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/reload the latest detail/i),
    });

    expect(state.adjustments).toHaveLength(0);
  });

  it("returns the existing adjustment on idempotent retry", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    const first = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-retry",
    });

    const second = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-retry",
    });

    expect(state.adjustments).toHaveLength(1);
    expect(first.idempotentReplay).toBe(false);
    expect(second.idempotentReplay).toBe(true);
    expect(second.adjustmentId).toBe(first.adjustmentId);
  });

  it("replays idempotently with stable effective summaries and no new writes (#260)", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    const first = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-replay",
    });

    expect(first.before.amount).toBe(25_000);
    expect(first.after.amount).toBe(20_000);

    const replay = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-replay",
    });

    // The replay reports the already-applied effective truth on both sides:
    // nothing is recomputed against the original, nothing new is written,
    // and no receipt delivery re-runs.
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.before.amount).toBe(20_000);
    expect(replay.after.amount).toBe(20_000);
    expect(replay.receiptOutcome).toBeNull();
    expect(state.adjustments).toHaveLength(1);
    expect(state.insertCount).toBe(1);
  });

  it("a retry with the same key replays its correction although the revision moved; a new key on a stale revision is refused (D-18, AL-2681 issue 2857 item 6: the key is looked up before the revision check; before, the retry answered 409 and never reached the replay) (#260)", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-stale-retry",
    });

    const replay = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-stale-retry",
      expectedRevision: "stale-revision-from-before-first-save",
    });

    expect(replay.idempotentReplay).toBe(true);

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        idempotencyKey: "key-new-on-stale",
        expectedRevision: "stale-revision-from-before-first-save",
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/reload the latest detail/i),
    });

    expect(state.adjustments).toHaveLength(1);
  });

  it("derives later corrections from the accumulated effective values, not the original (#260)", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    const first = await applyContributionCorrection({
      ...baseInput(state),
      idempotencyKey: "key-first",
    });

    expect(first.before.amount).toBe(25_000);
    expect(first.after.amount).toBe(20_000);

    const second = await applyContributionCorrection({
      ...baseInput(state),
      payload: { amount: 18_000 },
      idempotencyKey: "key-second",
    });

    // A genuinely new correction after an intervening change starts from the
    // effective value the first adjustment produced — original donation truth
    // stays 25_000 in the database and is never rewritten.
    expect(second.idempotentReplay).toBe(false);
    expect(second.before.amount).toBe(20_000);
    expect(second.after.amount).toBe(18_000);
    expect(state.adjustments).toHaveLength(2);
    expect(state.adjustments.map((row) => row.idempotency_key)).toEqual([
      "key-first",
      "key-second",
    ]);
  });

  it.each([
    { label: "email", receiptDelivery: { choice: "email" } },
    { label: "pdf", receiptDelivery: { choice: "pdf" } },
    {
      label: "defer",
      receiptDelivery: {
        choice: "defer",
        deferReason: "Donor asked us to wait",
      },
    },
    { label: "omitted", receiptDelivery: undefined },
  ])(
    "returns the WP8c boundary message with zero snapshots and zero mail for receipt-affecting corrections when receiptDelivery is $label",
    async ({ receiptDelivery }) => {
      sendEmailMock.mockReset();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        stagedGift: {
          id: "staged-1",
          donor_id: "donor-1",
          status: "posted",
          review_reason: null,
          receipt_status: "sent",
          crm_post_status: "posted",
          twenty_record_id: null,
        },
        donor: {
          id: "donor-1",
          email: "donor@example.com",
          do_not_contact: true,
          do_not_email: false,
        },
        policy: {
          default_choice: "email",
          allow_defer: false,
          defer_reason_required: true,
          require_delivery_action: true,
          email_capability: "contributions.manage_receipts",
          pdf_capability: "contributions.manage_receipts",
        },
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        payload: {
          amount: 20_000,
          ...(receiptDelivery ? { receiptDelivery } : {}),
        },
        actorCapabilities: [],
      });

      expect(result.status).toBe("applied");
      expect(result.receiptOutcome).toEqual({
        status: "not_required",
        reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
        snapshotId: null,
        affectedFields: ["amount"],
        requested: null,
        confirmed: null,
      });
      expect(state.adjustments).toHaveLength(1);
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(state.emailSendLogs ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    },
  );

  describe("a correction made before the first receipt went", () => {
    const unsentGift = (receiptStatus: string) => ({
      id: "staged-1",
      tenant_id: TENANT_ID,
      donation_id: DONATION_ID,
      donor_id: "donor-1",
      missionary_id: null,
      fund_id: null,
      stripe_raw_event_id: null,
      stripe_event_id: null,
      stripe_payment_intent_id: null,
      stripe_charge_id: null,
      amount: 25_000,
      currency: "usd",
      status: "posted",
      donor_match_status: "matched",
      allocation_status: "allocated",
      review_reason: null,
      receipt_status: receiptStatus,
      crm_post_status: "posted",
      crm_outbound_job_id: null,
      twenty_record_id: null,
      metadata: {},
    });

    const donor = {
      id: "donor-1",
      profile_id: null,
      name: "Ada Lovelace",
      email: "donor@example.com",
      do_not_email: false,
      do_not_contact: false,
    };

    const connected = () => {
      sendEmailMock.mockReset();
      sendEmailMock.mockResolvedValue({
        success: true,
        messageId: "msg-corrected",
        correlationId: "corr-corrected",
        recipientCount: 1,
        retryCount: 0,
      });
      readTenantEmailSettingsMock.mockReset();
      readTenantEmailSettingsMock.mockResolvedValue({
        is_connected: true,
        resend_api_key_encrypted: "enc",
        default_from_email: "receipts@org.example",
        default_from_name: "Org",
        reply_to_email: null,
      });
      decryptResendApiKeyMock.mockReset();
      decryptResendApiKeyMock.mockReturnValue("re_decrypted");
    };

    it.each([
      { receiptStatus: "pending", receiptDelivery: { choice: "email" } },
      { receiptStatus: "failed", receiptDelivery: { choice: "pdf" } },
      {
        receiptStatus: "pending",
        receiptDelivery: { choice: "defer", deferReason: "Later" },
      },
      { receiptStatus: "failed", receiptDelivery: undefined },
    ])(
      "while the first receipt reads $receiptStatus, a correction returns the WP8c boundary message with zero snapshots and zero mail",
      async ({ receiptStatus, receiptDelivery }) => {
        connected();

        const state: StubState = {
          adjustments: [],
          insertCount: 0,
          stagedGift: unsentGift(receiptStatus),
          donor,
        };

        const result = await applyContributionCorrection({
          ...baseInput(state),
          payload: {
            amount: 20_000,
            ...(receiptDelivery ? { receiptDelivery } : {}),
          },
          actorCapabilities: ["contributions.manage_receipts"],
        });

        expect(result.status).toBe("applied");
        expect(result.receiptOutcome).toEqual({
          status: "not_required",
          reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
          snapshotId: null,
          affectedFields: ["amount"],
          requested: null,
          confirmed: null,
        });
        expect(state.adjustments).toHaveLength(1);
        expect(state.snapshots ?? []).toHaveLength(0);
        expect(sendEmailMock).not.toHaveBeenCalled();
      },
    );

    it("while the payment is processing, a correction forces no receipt choice, makes no corrected receipt and mails nothing", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        donation: { ...donationRow, status: "processing" },
        stagedGift: unsentGift("pending"),
        donor,
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        payload: { amount: 20_000 },
        actorCapabilities: ["contributions.manage_receipts"],
      });

      expect(result.status).toBe("applied");
      expect(result.receiptOutcome).toBeNull();
      expect(state.adjustments).toHaveLength(1);
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it.each(["pending", "failed"])(
      "a payment-state correction from processing to completed, while the first receipt reads %s, asks for no receipt choice: it applies, makes no corrected receipt, and its keyed retry answers the same",
      async (receiptStatus) => {
        connected();

        const state: StubState = {
          adjustments: [],
          insertCount: 0,
          donation: { ...donationRow, status: "processing" },
          stagedGift: unsentGift(receiptStatus),
          donor,
        };

        const correction = {
          ...baseInput(state),
          actionType: "payment_state_correction" as const,
          payload: { status: "completed" },
          reason: "Stripe state reconciled",
          idempotencyKey: `key-completed-${receiptStatus}`,
          actorCapabilities: ["contributions.manage_receipts"],
        };

        const result = await applyContributionCorrection(correction);
        const retry = await applyContributionCorrection(correction);

        expect(result).toMatchObject({
          status: "applied",
          idempotentReplay: false,
          receiptOutcome: null,
        });
        expect(retry).toMatchObject({
          status: "applied",
          idempotentReplay: true,
          adjustmentId: result.adjustmentId,
          receiptOutcome: null,
        });
        expect(state.adjustments).toHaveLength(1);
        expect(state.snapshots ?? []).toHaveLength(0);
        expect(sendEmailMock).not.toHaveBeenCalled();
      },
    );

    it("replays the stored no-replacement decision after the ordinary receipt went", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        donation: { ...donationRow, status: "processing" },
        stagedGift: unsentGift("pending"),
        donor,
      };

      const input = {
        ...baseInput(state),
        actionType: "payment_state_correction" as const,
        payload: { status: "completed", receiptDelivery: { choice: "email" } },
        idempotencyKey: "complete-payment",
        actorCapabilities: ["contributions.manage_receipts"],
      };

      const first = await applyContributionCorrection(input);
      expect(first.receiptOutcome).toBeNull();
      state.stagedGift!.receipt_status = "sent";
      const replay = await applyContributionCorrection(input);
      expect(replay).toMatchObject({
        idempotentReplay: true,
        adjustmentId: first.adjustmentId,
        receiptOutcome: null,
      });
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("the same payment-state correction, applied as an approved correction request, asks for no receipt choice and makes no corrected receipt", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        donation: { ...donationRow, status: "processing" },
        stagedGift: unsentGift("pending"),
        donor,
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        actionType: "payment_state_correction",
        payload: { status: "completed" },
        reason: "Stripe state reconciled",
        actorCapabilities: ["contributions.manage_receipts"],
        correctionRequestApproval: {
          requestId: "request-1",
          deciderProfileId: "profile-2",
          decisionReason: "Checked against the processor",
        },
      });

      expect(result).toMatchObject({
        status: "applied",
        decisionRecorded: true,
        receiptOutcome: null,
      });
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("a payment-state correction from completed to processing, while the first receipt has not gone, still asks for no receipt choice", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        stagedGift: unsentGift("pending"),
        donor,
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        actionType: "payment_state_correction",
        payload: { status: "processing" },
        reason: "Stripe state reconciled",
        actorCapabilities: ["contributions.manage_receipts"],
      });

      expect(result).toMatchObject({ status: "applied", receiptOutcome: null });
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("a correction that sets the payment to refunded forces no receipt choice, makes no corrected receipt and mails nothing", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        stagedGift: unsentGift("pending"),
        donor,
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        actionType: "payment_state_correction",
        payload: { status: "refunded" },
        reason: "Stripe state reconciled",
        actorCapabilities: ["contributions.manage_receipts"],
      });

      expect(result.status).toBe("applied");
      expect(result.receiptOutcome).toBeNull();
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("a correction that sets the payment to refunded, while the first receipt has not gone, ignores an e-mail choice: no corrected receipt and nothing mailed", async () => {
      connected();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        stagedGift: unsentGift("pending"),
        donor,
      };

      const result = await applyContributionCorrection({
        ...baseInput(state),
        actionType: "payment_state_correction",
        payload: { status: "refunded", receiptDelivery: { choice: "email" } },
        reason: "Stripe state reconciled",
        actorCapabilities: ["contributions.manage_receipts"],
      });

      expect(result.status).toBe("applied");
      expect(result.receiptOutcome).toBeNull();
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("answers 409 and leaves the approval unapplied when the original is accepted after preview", async () => {
      connected();

      const rpc = vi.fn();

      const state: StubState = {
        adjustments: [],
        insertCount: 0,
        stagedGift: unsentGift("pending"),
        donor,
        interceptRpc: async (name, args, fallback) => {
          rpc(name, args);

          if (name !== "apply_contribution_adjustment_locked") {
            return await fallback();
          }

          expect(args.p_expected_receipt_decision).toBe("replace_first");
          expect(args.p_correction_request_id).toBe("approval-id");
          state.stagedGift!.receipt_status = "sent";

          return {
            data: null,
            error: { code: "40001", message: "receipt_decision_changed" },
          };
        },
      };

      const input = baseInput(state);

      const error = await applyContributionCorrection({
        ...input,
        payload: {
          amount: 20_000,
          receiptDelivery: {
            choice: "email",
          },
        },
        actorCapabilities: ["contributions.manage_receipts"],
        correctionRequestApproval: {
          requestId: "approval-id",
          deciderProfileId: "profile-1",
          decisionReason: null,
        },
      }).catch((error_: unknown) => error_);

      expect(error).toBeInstanceOf(Error);

      if (!(error instanceof Error)) {
        throw new Error("Expected receipt_decision_changed rejection");
      }

      expect(error).toMatchObject({
        status: 409,
        message:
          "This gift's receipt changed since you loaded it. Reload the gift and review it again.",
      });
      expect(error.message).not.toMatch(/receipt choice/i);
      expect(isStaleContributionErrorMessage(error.message)).toBe(true);
      expect(rpc).toHaveBeenCalledWith(
        "apply_contribution_adjustment_locked",
        expect.anything(),
      );
      expect(state.insertCount).toBe(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it.each([
      {
        label: "replace_first without choice",
        decision: "replace_first",
        receiptDelivery: undefined,
      },
      {
        label: "follow_up without choice",
        decision: "follow_up",
        receiptDelivery: undefined,
      },
      {
        label: "replace_first with defer",
        decision: "replace_first",
        receiptDelivery: { choice: "defer", deferReason: "Later" },
      },
      {
        label: "follow_up with email",
        decision: "follow_up",
        receiptDelivery: { choice: "email" },
      },
      {
        label: "follow_up with pdf",
        decision: "follow_up",
        receiptDelivery: { choice: "pdf" },
      },
    ])(
      "keyed retry ($label) returns the WP8c boundary outcome with zero snapshots and zero mail",
      async ({ decision, receiptDelivery }) => {
        connected();

        const state: StubState = {
          adjustments: [
            {
              id: "adj-1",
              tenant_id: TENANT_ID,
              donation_id: DONATION_ID,
              adjustment_type: "amount_correction",
              status: "applied",
              effective_values: { amountCents: 20_000 },
              reason: "data entry error",
              actor_profile_id: "profile-1",
              source_surface: "contribution_hub",
              receipt_decision: decision,
              idempotency_key: `key-${decision}`,
              created_at: "2026-06-01T00:00:00.000Z",
            },
          ],
          insertCount: 1,
          stagedGift: unsentGift(
            decision === "replace_first" ? "pending" : "sent",
          ),
          donor,
          policy: {
            default_choice: "email",
            allow_defer: false,
            defer_reason_required: true,
            require_delivery_action: true,
            email_capability: "contributions.manage_receipts",
            pdf_capability: "contributions.manage_receipts",
          },
        };

        const replay = await applyContributionCorrection({
          ...baseInput(state),
          payload: {
            amount: 20_000,
            ...(receiptDelivery ? { receiptDelivery } : {}),
          },
          idempotencyKey: `key-${decision}`,
          actorCapabilities: [],
        });

        expect(replay).toMatchObject({
          idempotentReplay: true,
          adjustmentId: "adj-1",
          receiptOutcome: {
            status: "not_required",
            reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
            snapshotId: null,
            affectedFields: ["amount"],
            requested: null,
            confirmed: null,
          },
        });
        expect(state.adjustments).toHaveLength(1);
        expect(state.snapshots ?? []).toHaveLength(0);
        expect(sendEmailMock).not.toHaveBeenCalled();
      },
    );

    it("a keyed retry reads only its own tenant's corrections of its own gift: a payment completed for another tenant or on another gift, and another tenant's row under the same key, change nothing", async () => {
      connected();

      const completed = {
        adjustment_type: "payment_state_correction",
        status: "applied",
        effective_values: { paymentStatus: "completed" },
        reason: "Stripe state reconciled",
        actor_profile_id: "profile-9",
        source_surface: "contribution_hub",
        created_at: "2026-05-31T00:00:00.000000Z",
      };

      const state: StubState = {
        adjustments: [
          {
            id: "adj-2",
            tenant_id: TENANT_ID,
            donation_id: DONATION_ID,
            adjustment_type: "amount_correction",
            status: "applied",
            effective_values: { amountCents: 20_000 },
            reason: "data entry error",
            actor_profile_id: "profile-1",
            source_surface: "contribution_hub",
            receipt_decision: "not_due",
            idempotency_key: "key-scoped",
            created_at: "2026-06-01T00:00:00.000001Z",
          },
        ],
        adjustmentsOutOfScope: [
          {
            ...completed,
            id: "adj-other-tenant",
            tenant_id: "tenant-2",
            donation_id: DONATION_ID,
            idempotency_key: "key-other-tenant",
          },
          {
            ...completed,
            id: "adj-other-gift",
            tenant_id: TENANT_ID,
            donation_id: "donation-2",
            idempotency_key: "key-other-gift",
          },
          {
            ...completed,
            id: "adj-same-key",
            tenant_id: "tenant-2",
            donation_id: "donation-3",
            idempotency_key: "key-scoped",
          },
        ],
        insertCount: 1,
        donation: { ...donationRow, status: "processing" },
        stagedGift: unsentGift("pending"),
        donor,
      };

      const retry = await applyContributionCorrection({
        ...baseInput(state),
        payload: { amount: 20_000 },
        idempotencyKey: "key-scoped",
        actorCapabilities: ["contributions.manage_receipts"],
      });

      expect(retry).toMatchObject({
        status: "applied",
        idempotentReplay: true,
        adjustmentId: "adj-2",
        receiptOutcome: null,
      });
      expect(state.adjustments).toHaveLength(1);
      expect(state.snapshots ?? []).toHaveLength(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it.each(["suppressed", "not_required"])(
      "a gift whose receipt reads %s gets no corrected receipt from a correction",
      async (receiptStatus) => {
        connected();

        const state: StubState = {
          adjustments: [],
          insertCount: 0,
          stagedGift: unsentGift(receiptStatus),
          donor,
        };

        const result = await applyContributionCorrection({
          ...baseInput(state),
          payload: { amount: 20_000, receiptDelivery: { choice: "email" } },
          actorCapabilities: ["contributions.manage_receipts"],
        });

        expect(result.status).toBe("applied");
        expect(result.receiptOutcome).toBeNull();
        expect(state.snapshots ?? []).toHaveLength(0);
        expect(sendEmailMock).not.toHaveBeenCalled();
      },
    );
  });

  it("applies a fund correction when the fund exists for the tenant", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
      funds: [{ id: FUND_VALID, name: "Clean Water Initiative" }],
    };

    const result = await applyContributionCorrection({
      ...baseInput(state),
      actionType: "fund_correction",
      payload: { fundId: FUND_VALID },
      reason: "Donor redirected the gift",
    });

    expect(state.adjustments).toHaveLength(1);
    expect(state.adjustments[0]).toMatchObject({
      adjustment_type: "fund_correction",
      effective_values: { fundId: FUND_VALID },
    });
    expect(result.before).toEqual(
      expect.objectContaining({
        fundId: null,
        designationName: "General Fund",
      }),
    );
    expect(result.after).toEqual(
      expect.objectContaining({
        fundId: FUND_VALID,
        designationName: "Clean Water Initiative",
      }),
    );
    expect(result.status).toBe("applied");
  });

  it("rejects unknown, cross-tenant, or malformed fund IDs before writing", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
      funds: [FUND_VALID],
    };

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "fund_correction",
        payload: { fundId: FUND_OTHER },
        reason: "Typo'd fund id",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/unknown fund/i),
    });

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "fund_correction",
        payload: { fundId: "not-a-real-uuid" },
        reason: "Pasted the wrong thing",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/unknown fund/i),
    });

    expect(state.adjustments).toHaveLength(0);
  });

  it("refuses the tenant's reserved fund before writing a correction", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
      funds: [{ id: FUND_VALID, system_purpose: "fee_cover" }],
    };

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "fund_correction",
        payload: { fundId: FUND_VALID },
        reason: "Requested designation",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/unknown fund/i),
    });
    expect(state.adjustments).toEqual([]);
  });

  it("rejects malformed reference payloads instead of clearing financial truth", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
      funds: [FUND_VALID],
    };

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "fund_correction",
        payload: {},
        reason: "Malformed client payload",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/fundId/),
    });

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "allocation_correction",
        payload: {
          designationLines: [{ amountCents: 10_000, fundId: 42 }],
        },
        reason: "Malformed client payload",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/fundId/),
    });

    expect(state.adjustments).toHaveLength(0);
  });

  it("allows allocation corrections to omit optional missionary IDs", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
      funds: [FUND_VALID],
    };

    const result = await applyContributionCorrection({
      ...baseInput(state),
      actionType: "allocation_correction",
      payload: { fundId: FUND_VALID },
      reason: "Reassign the fund only",
    });

    expect(state.adjustments).toHaveLength(1);
    expect(state.adjustments[0]).toMatchObject({
      effective_values: { fundId: FUND_VALID, missionaryId: null },
    });
    expect(result.status).toBe("applied");
  });

  it("allows a fund correction that explicitly clears the designation", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    const result = await applyContributionCorrection({
      ...baseInput(state),
      actionType: "fund_correction",
      payload: { fundId: null },
      reason: "Move to General Fund",
    });

    expect(state.adjustments).toHaveLength(1);
    expect(state.adjustments[0]).toMatchObject({
      effective_values: { fundId: null },
    });
    expect(result.status).toBe("applied");
  });

  it("validates payment-state corrections against the allowed status set", async () => {
    const state: StubState = {
      adjustments: [],
      insertCount: 0,
    };

    await applyContributionCorrection({
      ...baseInput(state),
      actionType: "payment_state_correction",
      payload: { status: " refunded " },
      reason: "Stripe state reconciled",
    });

    expect(state.adjustments[0]).toMatchObject({
      effective_values: { paymentStatus: "refunded" },
    });

    await expect(
      applyContributionCorrection({
        ...baseInput(state),
        actionType: "payment_state_correction",
        payload: { status: "not-a-status" },
        reason: "Bad status",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/status must be one of/i),
    });
    expect(state.adjustments).toHaveLength(1);
  });
});
