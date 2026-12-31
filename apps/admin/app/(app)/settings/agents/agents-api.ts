import {
  agentConnectionsSchema,
  agentSavedSchema,
  agentStoppedSchema,
  agentsSchema,
  agentsStoppedSchema,
  connectionDecisionSchema,
  connectionEndedSchema,
  connectionRequestSchema,
  programEndedSchema,
} from "@asym/api/admin/agents/answers";
import type { Agent } from "@asym/api/admin/agents/answers";
import { ownApiFetch } from "@asym/database/own-api";
import type { z } from "zod";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

export const AGENTS_QUERY_KEY = ["admin", "agents"] as const;

export const connectionsKey = (agentId: string) =>
  [...AGENTS_QUERY_KEY, "connections", agentId] as const;

const PATH = "/api/admin/agents";

export async function loadAgents(after: string | null, signal?: AbortSignal) {
  return await readRoute(
    () =>
      ownApiFetch(
        after === null ? PATH : `${PATH}?${new URLSearchParams({ after })}`,
        { signal },
      ),
    agentsSchema,
    {
      refused: "The agents couldn’t be read.",
      unread: unreadAnswer("The agents"),
    },
  );
}

export async function loadConnections(agentId: string, signal?: AbortSignal) {
  return await readRoute(
    () =>
      ownApiFetch(`${PATH}/connections?${new URLSearchParams({ agentId })}`, {
        signal,
      }),
    agentConnectionsSchema,
    {
      refused: "This agent’s programs couldn’t be read.",
      unread: unreadAnswer("This agent’s programs"),
    },
  );
}

const post = async <Schema extends z.ZodType>(
  path: string,
  body: Readonly<Record<string, RouteBody>>,
  schema: Schema,
  refused: string,
): Promise<z.output<Schema>> =>
  await writeRoute(
    () =>
      ownApiFetch(`${PATH}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    schema,
    { refused },
  );

export interface GivenRights {
  readonly agentId: string;
  readonly capabilities: readonly string[];
  readonly expiresAt: string | null;
}

export const makeAgent = (asked: GivenRights & { readonly name: string }) =>
  post("", { ...asked }, agentSavedSchema, "The agent couldn’t be made.");

export const setAgentRights = (
  asked: GivenRights & { readonly updatedAt: string },
) =>
  post(
    "/rights",
    { ...asked },
    agentSavedSchema,
    "The agent’s rights couldn’t be saved.",
  );

export const stopAgent = (agentId: string) =>
  post(
    "/stop",
    { agentId, reason: null },
    agentStoppedSchema,
    "The agent couldn’t be stopped.",
  );

export const stopAllAgents = () =>
  post(
    "/stop-all",
    { reason: null },
    agentsStoppedSchema,
    "The agents couldn’t be stopped.",
  );

export const endConnection = (connectionId: string) =>
  post(
    "/connections/end",
    { connectionId },
    connectionEndedSchema,
    "The program couldn’t be disconnected.",
  );

export const endProgram = (clientId: string) =>
  post(
    "/programs/end",
    { clientId },
    programEndedSchema,
    "The program couldn’t be disconnected.",
  );

export const startConnection = (requestId: string, query: string) =>
  post(
    "/connections/start",
    { requestId, query },
    connectionRequestSchema,
    "Core couldn’t read what the program asked.",
  );

export const allowConnection = (asked: {
  readonly requestId: string;
  readonly agentId: string;
  readonly legalEntityId: string;
  readonly capabilities: readonly string[];
}) =>
  post(
    "/connections/allow",
    { ...asked },
    connectionDecisionSchema,
    "The program couldn’t be connected.",
  );

export const refuseConnection = (requestId: string) =>
  post(
    "/connections/refuse",
    { requestId },
    connectionDecisionSchema,
    "Core couldn’t refuse the program.",
  );

export type AgentRight = Agent["rights"][number];
