"use client";

import * as React from "react";

import { useSupportAgents } from "./use-support-agents";
import { useSupportInboxCover } from "./use-support-inbox-settings";

export function useAssignableSupportAgents() {
  const { data: agents } = useSupportAgents();
  const assignable = useSupportInboxCover().data?.agents;

  return React.useMemo(
    () =>
      assignable
        ? agents.filter((agent) => assignable.includes(agent.id))
        : agents,
    [agents, assignable],
  );
}
