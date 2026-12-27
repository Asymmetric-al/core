import { z } from "zod";

export const connectionRequestSchema = z.object({
  requestId: z.uuid(),
  isOpen: z.boolean(),
  expiresAt: z.string(),
  program: z.object({ host: z.string(), name: z.string().nullable() }),
  goesTo: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("website"), host: z.string() }),
    z.object({ kind: z.literal("this_computer") }),
  ]),
  address: z.string(),
  capabilitiesAsked: z.array(z.string()).nullable(),
  legalEntities: z.array(z.object({ id: z.guid(), name: z.string() })),
});

export type ConnectionRequest = z.infer<typeof connectionRequestSchema>;

export const connectionDecisionSchema = z.object({
  location: z.string().nullable(),
});

export type ConnectionDecision = z.infer<typeof connectionDecisionSchema>;

export const agentConnectionSchema = z.object({
  id: z.guid(),
  clientId: z.string(),
  programHost: z.string(),
  programName: z.string(),
  legalEntityName: z.string(),
  capabilities: z.array(z.string()),
  allowedBy: z.string().nullable(),
  connectedAt: z.string(),
  expiresAt: z.string(),
  refreshedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  endCause: z.string().nullable(),
});

export type AgentConnection = z.infer<typeof agentConnectionSchema>;

export const agentConnectionsSchema = z.object({
  connections: z.array(agentConnectionSchema),
  hasMore: z.boolean(),
});

export type AgentConnections = z.infer<typeof agentConnectionsSchema>;

export const connectionEndedSchema = z.object({
  changed: z.boolean(),
  endedAt: z.string().nullable(),
  endCause: z.string().nullable(),
});

export type ConnectionEnded = z.infer<typeof connectionEndedSchema>;

export const programEndedSchema = z.object({
  connections: z.number().int(),
  codes: z.number().int(),
});

export type ProgramEnded = z.infer<typeof programEndedSchema>;

export const agentsStoppedSchema = z.object({ stopped: z.number().int() });

export type AgentsStopped = z.infer<typeof agentsStoppedSchema>;
