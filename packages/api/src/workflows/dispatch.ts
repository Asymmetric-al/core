import { envelopeInvalidMessage } from "./envelope-guard";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  workflowEventEnvelopeSchema,
  memberInvitationEvent,
  MEMBER_INVITATION_EVENT,
  receiptResendEvent,
} from "./events";
import type { WorkflowEventEnvelope } from "./events";
import { inngest } from "./inngest/client";

interface WorkflowSendPayload {
  id?: string;
  name: string;
  data: WorkflowEventEnvelope;
}

interface WorkflowSendClient {
  send: (payload: WorkflowSendPayload) => Promise<{ ids: string[] }>;
}

export interface WorkflowDispatchInput {
  name: string;
  envelope: WorkflowEventEnvelope;
  /**
   * Optional Inngest event id for handoff-level deduplication. This only
   * prevents duplicate handoffs; product idempotency keys and product work
   * claims remain the guard for business effects.
   */
  dedupeId?: string;
}

export interface WorkflowDispatchResult {
  dispatched: boolean;
  eventIds: string[];
  error: string | null;
}

function eventSchema(input: WorkflowDispatchInput) {
  if (input.name === MEMBER_INVITATION_EVENT) {
    return memberInvitationEvent;
  }

  if (input.name === CONTRIBUTION_RECEIPT_RESEND_EVENT) {
    return receiptResendEvent;
  }

  return workflowEventEnvelopeSchema;
}

/**
 * The dispatch adapter hands a validated workflow event envelope to Inngest.
 * It never throws: callers (the dispatch ledger in ./ledger.ts and
 * ./recovery.ts) decide how to record and recover failed handoffs.
 */
export function createWorkflowDispatcher(
  client: WorkflowSendClient = inngest,
): (input: WorkflowDispatchInput) => Promise<WorkflowDispatchResult> {
  return async function dispatchWorkflowEvent(input) {
    const parsed = eventSchema(input).safeParse(input.envelope);

    if (!parsed.success) {
      return {
        dispatched: false,
        eventIds: [],
        error: envelopeInvalidMessage(parsed.error),
      };
    }

    try {
      const payload: WorkflowSendPayload = {
        name: input.name,
        data: parsed.data,
      };

      if (input.dedupeId) {
        payload.id = input.dedupeId;
      }

      const sent = await client.send(payload);

      return { dispatched: true, eventIds: sent.ids, error: null };
    } catch (error) {
      const message =
        input.name !== MEMBER_INVITATION_EVENT && error instanceof Error
          ? error.message
          : "workflow_dispatch_failed";

      return { dispatched: false, eventIds: [], error: message };
    }
  };
}

export const dispatchWorkflowEvent = createWorkflowDispatcher();
