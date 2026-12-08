import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import { describe, expect, it, vi } from "vitest";

import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";
import {
  createContributionCorrectionRequestInSupabase,
  decideContributionCorrectionRequest,
} from "../../../../../packages/api/src/admin/contribution-operations/correction-requests";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "tenant-1";
const REQUEST_ID = "request-1";

interface RequestRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  donation_id: string;
  action_type: string;
  payload: Record<string, unknown>;
  reason: string;
  requested_by_profile_id: string | null;
  source_surface: string;
  status: string;
}

interface StubState {
  request: RequestRow;
  auditInserts: Array<Record<string, unknown>>;
  storedReceiptDecision?: string;
  insertedRequests?: Array<Record<string, unknown>>;
}

function pendingRequest(): RequestRow {
  return {
    id: REQUEST_ID,
    tenant_id: TENANT_ID,
    donation_id: "donation-1",
    action_type: "amount_correction",
    payload: { amount: 20_000 },
    reason: "Donor reported the wrong amount",
    requested_by_profile_id: "requester-1",
    source_surface: "donor_crm_record",
    status: "pending",
    expected_revision: null,
    receipt_delivery_proposal: {},
    decided_by_profile_id: null,
    decided_at: null,
    decision_reason: null,
    applied_adjustment_id: null,
    approval_task_id: null,
    follow_up_task_id: null,
    created_at: "2026-06-01T00:00:00.000Z",
  };
}

class QueryBuilder {
  private operation: "select" | "insert" | "update" = "select";
  private insertPayload: Record<string, unknown> | null = null;
  private updatePayload: Record<string, unknown> | null = null;
  private idempotencyKeyFilter: string | null = null;
  private statusFilter: string | null = null;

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
    if (this.table === "contribution_operation_audit_events") {
      this.state.auditInserts.push(payload);
    }
    return this;
  }

  update(payload: Record<string, unknown>) {
    this.operation = "update";
    this.updatePayload = payload;
    return this;
  }

  eq(column: string, value: unknown) {
    if (column === "status" && typeof value === "string") {
      this.statusFilter = value;
    }
    if (column === "idempotency_key" && typeof value === "string") {
      this.idempotencyKeyFilter = value;
    }
    return this;
  }

  order() {
    return this;
  }

  limit() {
    return this;
  }

  single() {
    return this;
  }

  maybeSingle() {
    return this;
  }

  private resolve(): {
    data: unknown;
    error: { code?: string; message: string } | null;
  } {
    if (this.table === "contribution_correction_requests") {
      if (this.operation === "insert" && this.insertPayload) {
        const insertedRequests = (this.state.insertedRequests ??= []);
        const idempotencyKey = this.insertPayload.idempotency_key;
        const duplicate =
          typeof idempotencyKey === "string" &&
          insertedRequests.some(
            (request) => request.idempotency_key === idempotencyKey,
          );

        if (duplicate) {
          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate correction request idempotency key",
            },
          };
        }

        const row = {
          id: `request-${insertedRequests.length + 1}`,
          created_at: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-01T00:00:00.000Z",
          ...this.insertPayload,
        };
        insertedRequests.push(row);
        return { data: { id: row.id }, error: null };
      }

      if (this.operation === "update") {
        if (
          this.statusFilter &&
          this.state.request.status !== this.statusFilter
        ) {
          return { data: [], error: null };
        }
        Object.assign(this.state.request, this.updatePayload);
        return { data: [{ id: this.state.request.id }], error: null };
      }
      if (this.idempotencyKeyFilter) {
        const existing = (this.state.insertedRequests ?? []).find(
          (request) => request.idempotency_key === this.idempotencyKeyFilter,
        );
        return { data: existing ?? null, error: null };
      }
      return { data: { ...this.state.request }, error: null };
    }
    if (
      this.table === "contribution_adjustments" &&
      this.state.storedReceiptDecision
    ) {
      return {
        data: { receipt_decision: this.state.storedReceiptDecision },
        error: null,
      };
    }
    if (this.table === "contribution_approval_policies") {
      return { data: null, error: null };
    }
    if (this.table === "contribution_operation_audit_events") {
      return {
        data: { id: `audit-${this.state.auditInserts.length}` },
        error: null,
      };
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
      return new QueryBuilder(table, state);
    },
  } as unknown as AdminSupabaseClient;
}

function approverDependencies(state?: StubState) {
  return {
    applyCorrection: vi.fn().mockResolvedValue({
      before: { amount: 25_000 },
      after: { amount: 20_000 },
      status: "applied" as const,
      adjustmentId: "adj-1",
      idempotentReplay: false,
    }),
    createCorrectionRecord: vi.fn().mockResolvedValue("correction-1"),
    appendAuditEvent: vi.fn().mockImplementation(async (event) => {
      state?.auditInserts.push(event);
      return `audit-${state?.auditInserts.length ?? 1}`;
    }),
    loadContributionDetail: vi.fn().mockResolvedValue({ id: "donation-1" }),
  };
}

describe("createContributionCorrectionRequestInSupabase", () => {
  it("persists a pending request and returns the existing request on idempotent retry", async () => {
    const state: StubState = {
      request: pendingRequest(),
      auditInserts: [],
      insertedRequests: [],
    };
    const supabaseAdmin = createStub(state);
    const request = {
      tenantId: TENANT_ID,
      contributionId: "donation-1",
      actionType: "amount_correction" as const,
      payload: { amount: 20_000 },
      reason: "Donor reported the wrong amount",
      requestedByProfileId: "requester-1",
      sourceSurface: "donor_crm_record" as const,
      expectedRevision: "rev-1",
      idempotencyKey: "request-key-1",
      receiptDeliveryProposal: { choice: "defer" },
    };

    const firstId = await createContributionCorrectionRequestInSupabase({
      supabaseAdmin,
      request,
    });
    const secondId = await createContributionCorrectionRequestInSupabase({
      supabaseAdmin,
      request,
    });

    expect(firstId).toBe("request-1");
    expect(secondId).toBe(firstId);
    expect(state.insertedRequests).toHaveLength(1);
    expect(state.insertedRequests![0]).toMatchObject({
      tenant_id: TENANT_ID,
      donation_id: "donation-1",
      status: "pending",
      expected_revision: "rev-1",
      receipt_delivery_proposal: { choice: "defer" },
    });
  });
});

describe("decideContributionCorrectionRequest", () => {
  it("blocks a requester from approving the request their own action created end-to-end (#261)", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };

    // Route the high-risk correction through the shared action executor as
    // requester-1; the created request carries that requester identity.
    const createCorrectionRequest = vi.fn(
      async (input: { requestedByProfileId: string | null }) => {
        state.request = {
          ...pendingRequest(),
          requested_by_profile_id: input.requestedByProfileId,
        };
        return REQUEST_ID;
      },
    );
    const executed = await executeContributionAction({
      tenantId: TENANT_ID,
      actorProfileId: "requester-1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation-1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: { amount: 20_000 },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: {
        applyCorrection: vi.fn(),
        createCorrectionRequest,
        appendAuditEvent: vi.fn().mockResolvedValue("audit-1"),
        loadContributionDetail: vi.fn().mockResolvedValue({
          id: "donation-1",
        }),
      },
    });
    expect(executed.approvalStatus).toBe("pending_approval");
    expect(state.request.requested_by_profile_id).toBe("requester-1");

    // The same profile that requested the correction cannot approve it under
    // the default separation-of-duties policy.
    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "requester-1",
        deciderCapabilities: ["contributions.approve_corrections"],
        dependencies: approverDependencies(state),
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(state.request.status).toBe("pending");
  });

  it("blocks the requester from approving their own request under separation of duties", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "requester-1",
        deciderCapabilities: ["contributions.approve_corrections"],
        dependencies: approverDependencies(state),
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(state.request.status).toBe("pending");
  });

  it("applies approved corrections through the shared contract and records the outcome", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    const dependencies = approverDependencies(state);
    const recordOutcome = vi.fn().mockResolvedValue(undefined);

    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      dependencies,
      recordOutcome,
    });

    // The approval task closes and the requester is notified (ADR-CD-027).
    expect(recordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "approved",
        request: expect.objectContaining({
          id: REQUEST_ID,
          status: "approved",
        }),
      }),
    );

    expect(dependencies.applyCorrection).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        contributionId: "donation-1",
        actionType: "amount_correction",
        payload: { amount: 20_000 },
        reason: "Donor reported the wrong amount",
        idempotencyKey: `correction-request-apply/${TENANT_ID}/${REQUEST_ID}`,
      }),
    );

    expect(state.request.status).toBe("approved");
    expect(state.request.decided_by_profile_id).toBe("approver-1");
    expect(state.request.applied_adjustment_id).toBe("adj-1");
    expect(outcome.result?.adjustmentId).toBe("adj-1");
    expect(outcome.approvalPolicy).toMatchObject({
      ownershipMode: "separation_of_duties",
    });
    expect(
      state.auditInserts.some(
        (event) =>
          (event.downstreamEffects as Record<string, unknown> | undefined)
            ?.decision === "approved",
      ),
    ).toBe(true);
  });

  it("applies approved refund requests despite a stale stored revision (no 409)", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.action_type = "refund";
    state.request.payload = { amount: 5000 };
    state.request.reason = "Donor requested a refund";
    // Stored at request time and stale by construction: creating the request
    // inserts a request row and an audit event, both of which change the
    // detail revision fingerprint before anyone can approve (#265).
    state.request.expected_revision = "revision-at-request-time";
    const refundContribution = vi.fn().mockResolvedValue({
      provider: "stripe",
      status: "succeeded",
      referenceId: "re_1",
    });
    const dependencies = {
      ...approverDependencies(state),
      refundContribution,
    };

    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.run_refunds",
      ],
      dependencies,
    });

    // The stale pre-request revision must NOT be replayed into the apply:
    // the pending-status compare-and-set plus the approver's review are the
    // concurrency control at apply time.
    expect(refundContribution).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        contributionId: "donation-1",
        amount: 5000,
        expectedRevision: null,
        confirmationToken: `correction-request/${REQUEST_ID}`,
        idempotencyKey: `correction-request-apply/${TENANT_ID}/${REQUEST_ID}`,
      }),
    );
    expect(state.request.status).toBe("approved");
    expect(outcome.result?.providerOutcome?.status).toBe("succeeded");
  });

  it("passes requester and approver receipt delivery choices into the approved correction payload", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.receipt_delivery_proposal = {
      choice: "defer",
      deferReason: "Requester asked finance to wait",
    };
    const dependencies = approverDependencies(state);

    await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      reason: "Finance reviewed the receipt plan",
      receiptDelivery: { choice: "pdf" },
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      dependencies,
    });

    expect(dependencies.applyCorrection).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: null,
        payload: {
          amount: 20_000,
          receiptDelivery: { choice: "pdf" },
          requestedReceiptDelivery: {
            choice: "defer",
            deferReason: "Requester asked finance to wait",
          },
        },
      }),
    );
    expect(
      state.auditInserts.some(
        (event) =>
          (event.downstreamEffects as Record<string, unknown> | undefined)
            ?.receiptDeliveryChangedByApprover === true,
      ),
    ).toBe(true);
  });

  it("approves requests when the applied correction reports failed receipt delivery", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.receipt_delivery_proposal = { choice: "email" };
    const dependencies = approverDependencies(state);
    dependencies.applyCorrection.mockResolvedValueOnce({
      before: { amount: 25_000 },
      after: { amount: 20_000 },
      status: "applied" as const,
      adjustmentId: "adj-1",
      idempotentReplay: false,
      receiptOutcome: {
        status: "failed" as const,
        reason:
          "The updated receipt email could not be sent. Check email send logs for provider details.",
        snapshotId: "snap-1",
        affectedFields: ["amount"],
        requested: { choice: "email" as const },
        confirmed: { choice: "email" as const },
      },
    });

    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      dependencies,
    });

    expect(state.request.status).toBe("approved");
    expect(state.request.applied_adjustment_id).toBe("adj-1");
    expect(outcome.result?.receiptOutcome).toMatchObject({
      status: "failed",
      snapshotId: "snap-1",
    });
    expect(state.auditInserts).toContainEqual(
      expect.objectContaining({
        downstreamEffects: expect.objectContaining({
          decision: "approved",
          receiptSnapshotId: "snap-1",
          receiptDeliveryRequested: {
            choice: "email",
            deferReason: null,
          },
          receiptDeliveryConfirmed: {
            choice: "email",
            deferReason: null,
          },
        }),
      }),
    );
  });

  it("requires a rejection reason and records requester follow-up work", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "reject",
        reason: "  ",
        deciderProfileId: "approver-1",
        deciderCapabilities: ["contributions.approve_corrections"],
        dependencies: approverDependencies(state),
      }),
    ).rejects.toMatchObject({ status: 400 });

    const createFollowUpTask = vi.fn().mockResolvedValue("task-1");
    const recordOutcome = vi.fn().mockResolvedValue(undefined);
    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "reject",
      reason: "Amount does not match the bank deposit",
      deciderProfileId: "approver-1",
      deciderCapabilities: ["contributions.approve_corrections"],
      dependencies: approverDependencies(state),
      createFollowUpTask,
      recordOutcome,
    });

    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        decisionReason: "Amount does not match the bank deposit",
      }),
    );
    expect(state.request.status).toBe("rejected");
    expect(state.request.decision_reason).toBe(
      "Amount does not match the bank deposit",
    );
    expect(state.request.follow_up_task_id).toBe("task-1");
    expect(outcome.request.status).toBe("rejected");
    expect(recordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "rejected",
        request: expect.objectContaining({
          id: REQUEST_ID,
          status: "rejected",
        }),
      }),
    );
  });

  it("returns the recorded outcome for repeated decisions instead of duplicating work", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.status = "approved";
    const dependencies = approverDependencies(state);

    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: ["contributions.approve_corrections"],
      dependencies,
    });

    expect(outcome.idempotentReplay).toBe(true);
    expect(dependencies.applyCorrection).not.toHaveBeenCalled();
    expect(state.auditInserts).toHaveLength(0);

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "reject",
        reason: "changed my mind",
        deciderProfileId: "approver-1",
        deciderCapabilities: ["contributions.approve_corrections"],
        dependencies,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("reruns idempotent outcome handling when a same-decision replay recovers follow-through", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.status = "approved";
    state.request.decision_reason = "Approved after finance review";
    const dependencies = approverDependencies(state);
    const recordOutcome = vi.fn().mockResolvedValue(undefined);

    const outcome = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: ["contributions.approve_corrections"],
      dependencies,
      recordOutcome,
    });

    expect(outcome.idempotentReplay).toBe(true);
    expect(dependencies.applyCorrection).not.toHaveBeenCalled();
    expect(state.auditInserts).toHaveLength(0);
    expect(recordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "approved",
        decisionReason: "Approved after finance review",
        request: expect.objectContaining({
          id: REQUEST_ID,
          status: "approved",
        }),
      }),
    );
  });

  it("A3: reject records the decision before creating any follow-up task and creates nothing when a concurrent reviewer already decided", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    const order: string[] = [];
    const base = createStub(state);
    let updateCalls = 0;
    const racingClient = {
      from(table: string) {
        const builder = base.from(table) as unknown as Record<string, unknown>;
        if (table === "contribution_correction_requests") {
          const origUpdate = builder.update as (...args: unknown[]) => unknown;
          builder.update = (...args: unknown[]) => {
            updateCalls += 1;
            order.push(`update:${updateCalls}`);
            if (updateCalls === 1) {
              state.request.status = "approved";
            }
            return origUpdate.apply(builder, args);
          };
        }
        return builder;
      },
    } as unknown as AdminSupabaseClient;
    const createFollowUpTask = vi.fn(async () => {
      order.push("followUpTask");
      return "task-should-not-exist";
    });

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: racingClient,
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "reject",
        reason: "Concurrent reject loser",
        deciderProfileId: "approver-2",
        deciderCapabilities: ["contributions.approve_corrections"],
        dependencies: approverDependencies(state),
        createFollowUpTask,
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(createFollowUpTask).not.toHaveBeenCalled();
    expect(order).toEqual(["update:1"]);
    expect(state.auditInserts).toHaveLength(0);
  });

  it("A3: approve forwards correctionRequestApproval to applyCorrection so the request decision and adjustment commit in one transaction", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    const dependencies = approverDependencies(state);
    dependencies.applyCorrection.mockResolvedValueOnce({
      before: { amount: 25_000 },
      after: { amount: 20_000 },
      status: "applied" as const,
      adjustmentId: "adj-atomic-1",
      idempotentReplay: false,
      decisionRecorded: true,
    } as Awaited<ReturnType<typeof dependencies.applyCorrection>>);

    let separateDecisionUpdates = 0;
    const base = createStub(state);
    const trackingClient = {
      from(table: string) {
        const builder = base.from(table) as unknown as Record<string, unknown>;
        if (table === "contribution_correction_requests") {
          const origUpdate = builder.update as (...args: unknown[]) => unknown;
          builder.update = (...args: unknown[]) => {
            separateDecisionUpdates += 1;
            return origUpdate.apply(builder, args);
          };
        }
        return builder;
      },
    } as unknown as AdminSupabaseClient;

    await decideContributionCorrectionRequest({
      supabaseAdmin: trackingClient,
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      reason: "Verified against bank deposit",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      dependencies,
    });

    expect(dependencies.applyCorrection).toHaveBeenCalledWith(
      expect.objectContaining({
        correctionRequestApproval: {
          requestId: REQUEST_ID,
          deciderProfileId: "approver-1",
          decisionReason: "Verified against bank deposit",
        },
      }),
    );
    expect(separateDecisionUpdates).toBe(0);
  });

  it("K2: approval replay reports the live refund without executing it, then returns its completed decision", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.action_type = "refund";
    state.request.payload = { amount: 5000 };
    state.request.status = "approved";
    state.request.decided_by_profile_id = "approver-1";
    const key = `correction-request-apply/${TENANT_ID}/${REQUEST_ID}`;
    let attemptState: "claimed" | "finalized" = "claimed";

    const base = createStub(state);
    const clientWithAttempts = {
      from(table: string) {
        if (table === "contribution_refund_attempts") {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            maybeSingle: async () => ({
              data: {
                id: "attempt-k2",
                tenant_id: TENANT_ID,
                donation_id: "donation-1",
                idempotency_key: key,
                requested_amount: 5000,
                state: attemptState,
                provider_outcome:
                  attemptState === "finalized"
                    ? {
                        provider: "stripe",
                        status: "succeeded",
                        referenceId: "re_k2",
                      }
                    : null,
                provider_reference_id:
                  attemptState === "finalized" ? "re_k2" : null,
                correction_id: null,
                claimed_at: "2026-12-01T00:00:00.000Z",
                finalized_at:
                  attemptState === "finalized"
                    ? "2026-12-01T00:01:00.000Z"
                    : null,
                created_at: "2026-12-01T00:00:00.000Z",
                updated_at: "2026-12-01T00:00:00.000Z",
              },
              error: null,
            }),
          };
        }
        return base.from(table);
      },
    } as unknown as AdminSupabaseClient;

    const refundContribution = vi.fn();
    const dependencies = {
      ...approverDependencies(state),
      refundContribution,
    };

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: clientWithAttempts,
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "approver-1",
        deciderCapabilities: [
          "contributions.approve_corrections",
          "contributions.run_refunds",
        ],
        dependencies,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/in progress/i),
    });
    expect(refundContribution).not.toHaveBeenCalled();
    expect(state.auditInserts).toEqual([]);
    attemptState = "finalized";

    const secondReplay = await decideContributionCorrectionRequest({
      supabaseAdmin: clientWithAttempts,
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.run_refunds",
      ],
      dependencies,
    });
    expect(refundContribution).not.toHaveBeenCalled();
    expect(secondReplay.idempotentReplay).toBe(true);
  });

  it("K4: refuses approving a donor_relink correction request with 501 without mutating status or calling relinkDonor, while rejection still works", async () => {
    const state: StubState = { request: pendingRequest(), auditInserts: [] };
    state.request.action_type = "donor_relink";
    state.request.payload = { donorId: "donor-2" };
    const relinkDonor = vi.fn().mockResolvedValue({
      before: { donorId: "donor-1" },
      after: { donorId: "donor-2" },
    });
    const dependencies = {
      ...approverDependencies(state),
      relinkDonor,
    };

    await expect(
      decideContributionCorrectionRequest({
        supabaseAdmin: createStub(state),
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "approver-1",
        deciderCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        dependencies,
      }),
    ).rejects.toMatchObject({ status: 501 });

    expect(relinkDonor).not.toHaveBeenCalled();
    expect(state.request.status).toBe("pending");

    const rejected = await decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "reject",
      reason: "Relink directly instead",
      deciderProfileId: "approver-1",
      deciderCapabilities: ["contributions.approve_corrections"],
      dependencies,
    });
    expect(rejected.request.status).toBe("rejected");
  });

  it.each(["missing", "failed"] as const)(
    "K7: replaying approval with a %s receipt completes delivery exactly once",
    async (initial) => {
      const state: StubState = { request: pendingRequest(), auditInserts: [] };
      state.request.status = "approved";
      state.request.applied_adjustment_id = "adj-k7";
      state.request.payload.confirmedReceiptDelivery = { choice: "email" };
      state.request.decided_by_profile_id = "approver-1";
      state.request.receipt_delivery_proposal = { choice: "defer" };
      let receiptSent = false;

      const base = createStub(state);
      const attempts = [
        {
          id: "parent",
          resend_of: null,
          status: "failed",
          requested_at: "2026-01-01",
        },
        {
          id: "retry",
          resend_of: "parent",
          status: "sent",
          requested_at: "2026-01-01",
        },
      ];
      const clientWithReceipts = {
        rpc: async (name: string, args: Record<string, unknown>) => {
          expect(name).toBe("correction_receipt_latest_attempt");
          expect(args).toEqual({
            p_tenant_id: TENANT_ID,
            p_snapshot_id: "snap-k7",
          });
          const visible = receiptSent ? attempts : attempts.slice(0, 1);
          return {
            data: visible.filter(
              (attempt) => !visible.some((row) => row.resend_of === attempt.id),
            ),
            error: null,
          };
        },
        from(table: string) {
          if (table === "contribution_receipt_snapshots") {
            return {
              select() {
                return this;
              },
              eq() {
                return this;
              },
              order() {
                return this;
              },
              limit() {
                return this;
              },
              maybeSingle: async () => ({
                data:
                  receiptSent || initial === "failed"
                    ? { id: "snap-k7", kind: "email" }
                    : null,
                error: null,
              }),
            };
          }
          return base.from(table);
        },
      } as unknown as AdminSupabaseClient;

      const dependencies = approverDependencies(state);
      dependencies.applyCorrection.mockImplementation(async () => {
        receiptSent = true;
        return {
          before: { amount: 25_000 },
          after: { amount: 20_000 },
          status: "applied" as const,
          adjustmentId: "adj-k7",
          idempotentReplay: true,
          receiptOutcome: {
            status: "emailed" as const,
            reason: null,
            snapshotId: "snap-k7",
            affectedFields: ["amount"],
            requested: { choice: "email" as const },
            confirmed: { choice: "email" as const },
          },
        };
      });

      const firstReplay = await decideContributionCorrectionRequest({
        supabaseAdmin: clientWithReceipts,
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "approver-1",
        deciderCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        dependencies,
      });

      expect(dependencies.applyCorrection).toHaveBeenCalledTimes(1);
      expect(firstReplay.result?.receiptOutcome).toMatchObject({
        status: "emailed",
        snapshotId: "snap-k7",
      });

      const secondReplay = await decideContributionCorrectionRequest({
        supabaseAdmin: clientWithReceipts,
        tenantId: TENANT_ID,
        requestId: REQUEST_ID,
        decision: "approve",
        deciderProfileId: "approver-1",
        deciderCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        dependencies,
      });

      expect(dependencies.applyCorrection).toHaveBeenCalledTimes(1);
      expect(secondReplay.idempotentReplay).toBe(true);
    },
  );
});

it("does not resume an approved correction whose stored decision is not_due when the snapshot is absent", async () => {
  const state: StubState = {
    request: pendingRequest(),
    auditInserts: [],
    storedReceiptDecision: "not_due",
  };
  Object.assign(state.request, {
    status: "approved",
    applied_adjustment_id: "adj-1",
    decided_by_profile_id: "approver-1",
  });
  state.request.payload.confirmedReceiptDelivery = { choice: "email" };
  const dependencies = approverDependencies(state);
  const result = await decideContributionCorrectionRequest({
    supabaseAdmin: createStub(state),
    tenantId: TENANT_ID,
    requestId: REQUEST_ID,
    decision: "approve",
    deciderProfileId: "approver-1",
    deciderCapabilities: [
      "contributions.approve_corrections",
      "contributions.apply_corrections",
    ],
    dependencies,
  });
  expect(result.idempotentReplay).toBe(true);
  expect(dependencies.applyCorrection).not.toHaveBeenCalled();
});

it("keeps approval pending when the locked correction sees acceptance after the receipt preview", async () => {
  const state: StubState = { request: pendingRequest(), auditInserts: [] };
  const deps = approverDependencies(state);
  deps.applyCorrection.mockRejectedValueOnce(
    new ApiHttpError(
      409,
      "The receipt changed while applying this correction.",
    ),
  );
  await expect(
    decideContributionCorrectionRequest({
      supabaseAdmin: createStub(state),
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
      decision: "approve",
      deciderProfileId: "approver-1",
      deciderCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      dependencies: deps,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(state.request.status).toBe("pending");
  expect(state.request.applied_adjustment_id).toBeNull();
  expect(state.auditInserts).toEqual([]);
});
