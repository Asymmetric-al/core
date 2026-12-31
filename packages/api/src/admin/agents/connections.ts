import "server-only";

import { z } from "zod";

import type { AgentConnections } from "./answers";
import {
  AGENTS_CAPABILITY,
  agentRefused,
  answered,
  databaseAnswer,
} from "./command";
import { withOperation } from "../../shared/with-operation";

const listedSchema = z.object({
  connections: z.array(
    z.object({
      connection_id: z.guid(),
      client_id: z.string(),
      client_host: z.string(),
      client_name: z.string(),
      legal_entity_name: z.string(),
      capabilities: z.array(z.string()),
      allowed_by_name: z.string().nullable(),
      connected_at: z.string(),
      expires_at: z.string(),
      refreshed_at: z.string().nullable(),
      ended_at: z.string().nullable(),
      end_cause: z.string().nullable(),
    }),
  ),
  has_more: z.boolean(),
});

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const agentId = z
      .guid()
      .safeParse(request.nextUrl.searchParams.get("agentId"));

    if (!agentId.success) {
      throw agentRefused("AGENT_NOT_FOUND");
    }

    const { connections, has_more: hasMore } = databaseAnswer(
      listedSchema,
      await sessionClient.rpc("list_agent_connections", {
        p_tenant_id: auth.tenantId,
        p_agent_id: agentId.data,
      }),
    );

    return answered<AgentConnections>({
      connections: connections.map((row) => ({
        id: row.connection_id,
        clientId: row.client_id,
        programHost: row.client_host,
        programName: row.client_name,
        legalEntityName: row.legal_entity_name,
        capabilities: row.capabilities,
        allowedBy: row.allowed_by_name,
        connectedAt: row.connected_at,
        expiresAt: row.expires_at,
        refreshedAt: row.refreshed_at,
        endedAt: row.ended_at,
        endCause: row.end_cause,
      })),
      hasMore,
    });
  },
  { capability: AGENTS_CAPABILITY },
);
