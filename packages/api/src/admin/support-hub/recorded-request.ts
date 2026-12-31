import { serverEnv } from "@asym/env";
import { z } from "zod";

import { recordedRequestAnswer } from "./answers";
import { commandAnswer, SupportConflictError } from "./conflict";
import type { SupportCommandPorts } from "./conflict";
import type { recordSupportRequestSchema } from "./schemas";

const REQUEST_REFUSALS = {
  changed:
    "This request is already recorded, with the details you sent first. Open it to add an internal note.",
  future: "The time the request was made can’t be in the future.",
  inbox_gone: "This inbox isn’t there any more. Choose another one.",
  inbox_uncovered:
    "Nobody covers this inbox. Choose another one, or ask an administrator to choose who covers it.",
} as const;

const recorded = z.discriminatedUnion("outcome", [
  recordedRequestAnswer.extend({ outcome: z.literal("recorded") }),
  recordedRequestAnswer.extend({ outcome: z.literal("changed") }),
  z.object({ outcome: z.literal("future") }),
  z.object({ outcome: z.literal("inbox_gone") }),
  z.object({ outcome: z.literal("inbox_uncovered") }),
]);

export const takesRequests = () =>
  String(serverEnv.SUPPORT_REQUESTS_ENABLED) === "true";

export function requireRequestsOn() {
  if (!takesRequests()) {
    throw new SupportConflictError(
      "requests_off",
      "Support Hub can’t record requests yet.",
    );
  }
}

export async function recordSupportRequest(
  { session, tenantId }: SupportCommandPorts,
  input: z.output<typeof recordSupportRequestSchema>,
): Promise<z.output<typeof recordedRequestAnswer>> {
  requireRequestsOn();

  const answer = commandAnswer(
    "record_support_request",
    recorded,
    await session.rpc("record_support_request", {
      p_tenant_id: tenantId,
      p_request_id: input.requestId,
      p_inbox_id: input.inboxId,
      p_channel: input.channel,
      p_title: input.title,
      p_details: input.account,
      p_person_name: input.personName,
      p_callback: input.callback,
      p_received_at: input.receivedAt,
      p_received_on: input.receivedOn,
    }),
  );

  if (answer.outcome !== "recorded") {
    throw new SupportConflictError(
      `request_${answer.outcome}`,
      REQUEST_REFUSALS[answer.outcome],
    );
  }

  return { conversationId: answer.conversationId };
}
