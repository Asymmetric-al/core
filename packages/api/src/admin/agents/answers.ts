import { z } from "zod";

export const agentSchema = z.object({
  id: z.guid(),
  name: z.string(),
  isActive: z.boolean(),
  isOwn: z.boolean(),
  ownerName: z.string().nullable(),
  rights: z.array(
    z.object({
      capability: z.string(),
      isOffered: z.boolean(),
      isHeldByOwner: z.boolean(),
    }),
  ),
  expiresAt: z.string().nullable(),
  updatedAt: z.string(),
  stoppedAt: z.string().nullable(),
  stopCause: z.string().nullable(),
});

export type Agent = z.infer<typeof agentSchema>;

const programAddressSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("live"), address: z.string() }),
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("unread") }),
]);

export type ProgramAddress = z.infer<typeof programAddressSchema>;

export const agentsSchema = z.object({
  canConnect: z.boolean(),
  programAddress: programAddressSchema.nullable(),
  rightsToGive: z.array(z.string()),
  agents: z.array(agentSchema),
  next: z.string().nullable(),
});

export type Agents = z.infer<typeof agentsSchema>;

export const agentSavedSchema = z.object({
  agentId: z.guid(),
  changed: z.boolean(),
});

export type AgentSaved = z.infer<typeof agentSavedSchema>;

export const agentStoppedSchema = z.object({ changed: z.boolean() });

export type AgentStopped = z.infer<typeof agentStoppedSchema>;

export const connectionRequestSchema = z.object({
  requestId: z.guid(),
  isOpen: z.boolean(),
  expiresAt: z.string(),
  program: z.object({
    clientId: z.string(),
    host: z.string(),
    name: z.string().nullable(),
  }),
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
  location: z.url({ protocol: /^https?$/u }).nullable(),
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
