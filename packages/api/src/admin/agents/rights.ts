import { z } from "zod";

export const givenRightsSchema = z.strictObject({
  agentId: z.guid(),
  capabilities: z.array(z.string().max(100)).max(50),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});

export const savedSchema = z.object({
  agent_id: z.guid(),
  changed: z.boolean(),
});
