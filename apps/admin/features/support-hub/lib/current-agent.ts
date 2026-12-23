"use client";

import { useMC } from "@asym/lib/mission-control/context";

import { useSupportAgents } from "../hooks/use-support-agents";

export function useCurrentSupportAgentId(): string | null {
  const { user } = useMC();
  const { data: agents } = useSupportAgents();

  if (!user) {
    return null;
  }

  const linked = agents.find((agent) => agent.userId === user.id);

  if (linked) {
    return linked.id;
  }

  const lookup = user.email.toLowerCase();

  const match = agents.find(
    (agent) =>
      !agent.userId &&
      (agent.id === user.id ||
        (lookup !== "" && agent.email.toLowerCase() === lookup)),
  );

  return match?.id ?? null;
}
