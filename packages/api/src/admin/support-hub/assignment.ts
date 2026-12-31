import { z } from "zod";

import type { AssignConversationInput } from "./adapter/types";
import { commandAnswer, SupportConflictError } from "./conflict";
import type { SupportCommandPorts } from "./conflict";

const holderSchema = z.object({ name: z.string().nullable() }).nullable();

const assignmentSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("assigned") }),
  z.object({ outcome: z.literal("changed"), assignee: holderSchema }),
  z.object({ outcome: z.literal("unavailable") }),
]);

export function assignmentChanged(assignee: z.output<typeof holderSchema>) {
  return new SupportConflictError(
    "assignment_changed",
    assignee
      ? `${assignee.name ?? "Somebody"} already has this conversation.`
      : "Nobody has this conversation any more. Look at it again first.",
  );
}

export async function assignConversation(
  { session, tenantId }: SupportCommandPorts,
  input: AssignConversationInput,
): Promise<void> {
  const answer = commandAnswer(
    "assign_support_conversation",
    assignmentSchema,
    await session.rpc("assign_support_conversation", {
      p_tenant_id: tenantId,
      p_request_id: input.requestId,
      p_conversation_id: input.conversationId,
      p_assignee_agent_id: input.assigneeAgentId,
      p_expected_agent_id: input.expectedAssigneeAgentId,
      p_reason: input.reason ?? "manual",
    }),
  );

  if (answer.outcome === "changed") {
    throw assignmentChanged(answer.assignee);
  }

  if (answer.outcome === "unavailable") {
    throw new SupportConflictError(
      "assignee_unavailable",
      "This person can’t take conversations now. Choose someone else.",
    );
  }
}
