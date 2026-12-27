import type { WorkflowDispatchRequestRow } from "../../src/workflows/ledger";

export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const REQUEST_ID = "33333333-3333-4333-8333-333333333333";

export function baseEnvelope() {
  return {
    tenantId: TENANT_ID,
    workflowName: "donations/saga.recovery.requested",
    schemaVersion: 1 as const,
    subject: { type: "donation_saga_outbox", id: "outbox-1" },
  };
}

export function ledgerRow(
  overrides: Partial<WorkflowDispatchRequestRow> = {},
): WorkflowDispatchRequestRow {
  return {
    id: REQUEST_ID,
    tenant_id: TENANT_ID,
    product_area: "donations",
    workflow_name: "donations/saga.recovery.requested",
    subject_type: "donation_saga_outbox",
    subject_id: "outbox-1",
    idempotency_key: "donation-saga/outbox-1",
    schema_version: 1,
    status: "pending",
    dispatch_attempts: 0,
    next_attempt_at: "2026-06-11T00:00:00.000Z",
    last_error_code: null,
    last_error_message: null,
    event_ids: [],
    context: {},
    dispatched_at: null,
    dead_letter_at: null,
    created_at: "2026-06-11T00:00:00.000Z",
    updated_at: "2026-06-11T00:00:00.000Z",
    ...overrides,
  };
}
