import type { WorkflowDispatchRequestRow } from "../../../../../packages/api/src/workflows/ledger";

export const TENANT_A = "11111111-1111-4111-8111-111111111111";
export const TENANT_B = "44444444-4444-4444-8444-444444444444";

export function recoverableRow(
  overrides: Partial<WorkflowDispatchRequestRow> = {},
): WorkflowDispatchRequestRow {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: TENANT_A,
    product_area: "donations",
    workflow_name: "donations/saga.recovery.requested",
    subject_type: "donation_saga_outbox",
    subject_id: "outbox-1",
    idempotency_key: "donation-saga/outbox-1",
    schema_version: 1,
    status: "failed",
    dispatch_attempts: 1,
    next_attempt_at: "2026-06-11T00:00:00.000Z",
    last_error_code: "workflow_dispatch_failed",
    last_error_message: "connect ECONNREFUSED",
    event_ids: [],
    context: {},
    dispatched_at: null,
    dead_letter_at: null,
    created_at: "2026-06-11T00:00:00.000Z",
    updated_at: "2026-06-11T00:00:00.000Z",
    ...overrides,
  };
}
