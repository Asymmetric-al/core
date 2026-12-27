import { envelopeInvalidMessage } from "./envelope-guard";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  workflowEventEnvelopeSchema,
  memberInvitationEvent,
  MEMBER_INVITATION_EVENT,
  receiptResendEvent,
  WORKFLOW_CHUNK_EVENT,
  workflowChunkEvent,
} from "./events";
import type { WorkflowEventEnvelope } from "./events";
import { inngest } from "./inngest/client";

interface WorkflowSendPayload {
  id?: string;
  name: string;
  data: WorkflowEventEnvelope;
}

interface WorkflowSendClient<Payload = WorkflowSendPayload> {
  send: (payload: Payload) => Promise<{ ids: string[] }>;
}

const WORKFLOW_EVENTS_PER_SEND = 100;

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

  if (input.name === WORKFLOW_CHUNK_EVENT) {
    return workflowChunkEvent;
  }

  return workflowEventEnvelopeSchema;
}

function workflowSendPayload(
  input: WorkflowDispatchInput,
  data: WorkflowEventEnvelope,
): WorkflowSendPayload {
  const payload: WorkflowSendPayload = { name: input.name, data };

  if (input.dedupeId) {
    payload.id = input.dedupeId;
  }

  return payload;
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
      const payload = workflowSendPayload(input, parsed.data);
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

export interface WorkflowBatchDispatchResult {
  sent: number;
  failed: number;
  eventIds: string[];
}

export function createWorkflowBatchDispatcher(
  client: WorkflowSendClient<WorkflowSendPayload[]> = inngest,
): (
  inputs: readonly WorkflowDispatchInput[],
) => Promise<WorkflowBatchDispatchResult> {
  return async function dispatchWorkflowEvents(inputs) {
    const result: WorkflowBatchDispatchResult = {
      sent: 0,
      failed: 0,
      eventIds: [],
    };

    const payloads: WorkflowSendPayload[] = [];

    for (const input of inputs) {
      const parsed = eventSchema(input).safeParse(input.envelope);

      if (parsed.success) {
        payloads.push(workflowSendPayload(input, parsed.data));
      } else {
        result.failed += 1;
      }
    }

    for (
      let start = 0;
      start < payloads.length;
      start += WORKFLOW_EVENTS_PER_SEND
    ) {
      const chunk = payloads.slice(start, start + WORKFLOW_EVENTS_PER_SEND);

      try {
        const sent = await client.send(chunk);
        result.sent += chunk.length;
        result.eventIds.push(...sent.ids);
      } catch {
        result.failed += chunk.length;
      }
    }

    return result;
  };
}

export const dispatchWorkflowEvent = createWorkflowDispatcher();

export const dispatchWorkflowEvents = createWorkflowBatchDispatcher();
