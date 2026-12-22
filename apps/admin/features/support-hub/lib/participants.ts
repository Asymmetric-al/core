import type { SupportAssignee, SupportParticipant } from "@asym/database/hooks";

export function toSupportParticipant(
  agent: SupportAssignee,
): SupportParticipant {
  return {
    id: agent.id,
    role: "agent",
    name: agent.name,
    email: agent.email,
    avatarUrl: agent.avatarUrl,
  };
}

/**
 * Resolve an agent id against a caller-owned agent list. The Support Hub
 * agents collection does not start sync on import, so lookups must not
 * snapshot a possibly empty collection.
 */
export function findSupportAgentParticipant(
  agents: readonly SupportAssignee[],
  agentId: string,
): SupportParticipant | undefined {
  const agent = agents.find((row) => row.id === agentId);

  if (!agent) {
    return undefined;
  }

  return toSupportParticipant(agent);
}
