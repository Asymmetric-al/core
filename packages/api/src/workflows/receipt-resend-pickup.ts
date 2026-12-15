import { rpcArgs } from "@asym/database/types";

export function receiptResendPickupArgs(ref: {
  dispatchRequestId: string;
  eventId: string;
}) {
  return rpcArgs("record_workflow_dispatch_outcome", {
    p_request_id: ref.dispatchRequestId,
    p_dispatched: true,
    p_event_ids: [ref.eventId],
    p_error_code: null,
    p_error_message: null,
    p_retry_backoff_seconds: null,
    p_attempt_already_counted: false,
  });
}
