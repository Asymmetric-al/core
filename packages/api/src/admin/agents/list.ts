import "server-only";

import { AGENT_ENDPOINT_PATH } from "@asym/auth/agent-paths";
import { AGENT_CAPABILITIES, contextCapabilities } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { z } from "zod";

import type { Agents, ProgramAddress } from "./answers";
import {
  AGENTS_CAPABILITY,
  agentRefused,
  answered,
  databaseAnswer,
} from "./command";
import { agentConnectionsIssuer } from "../../agent-access/connections-open";
import { readOrganizationWebsite } from "../../cms/organization-host";
import { withOperation } from "../../shared/with-operation";

const keySchema = z.object({
  is_active: z.boolean(),
  made_at: z.string(),
  agent_id: z.guid(),
});

const askedSchema = z.tuple([
  z.stringbool({ truthy: ["live"], falsy: ["stopped"] }),
  z.iso.datetime({ offset: true }),
  z.guid(),
]);

const listedSchema = z.object({
  agents: z.array(
    z.object({
      agent_id: z.guid(),
      name: z.string(),
      is_active: z.boolean(),
      is_own: z.boolean(),
      owner_name: z.string().nullable(),
      rights: z.array(
        z.object({
          capability: z.string(),
          offered: z.boolean(),
          held_by_owner: z.boolean(),
        }),
      ),
      expires_at: z.string().nullable(),
      updated_at: z.string(),
      stopped_at: z.string().nullable(),
      stop_cause: z.string().nullable(),
    }),
  ),
  next: keySchema.nullable(),
});

function readKey(after: string | null) {
  if (after === null) {
    return {};
  }

  const asked = askedSchema.safeParse(after.split("~"));

  if (!asked.success) {
    throw agentRefused("AGENT_NOT_FOUND");
  }

  const [isActive, madeAt, agentId] = asked.data;

  return {
    p_after_is_active: isActive,
    p_after_made_at: madeAt,
    p_after_agent_id: agentId,
  };
}

async function programAddressOf(
  request: Request,
  auth: AuthenticatedContext,
): Promise<ProgramAddress> {
  const website = await readOrganizationWebsite(request, auth);

  return website.state === "live"
    ? {
        state: "live",
        address: `https://${website.host}${AGENT_ENDPOINT_PATH}`,
      }
    : { state: website.state };
}

const keyOf = (next: z.infer<typeof keySchema> | null) =>
  next &&
  [next.is_active ? "live" : "stopped", next.made_at, next.agent_id].join("~");

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { agents, next } = databaseAnswer(
      listedSchema,
      await sessionClient.rpc("list_agents", {
        p_tenant_id: auth.tenantId,
        ...readKey(request.nextUrl.searchParams.get("after")),
      }),
    );

    const held = contextCapabilities(auth);
    const canConnect = agentConnectionsIssuer() !== null;

    return answered<Agents>({
      canConnect,
      programAddress: canConnect ? await programAddressOf(request, auth) : null,
      rightsToGive: AGENT_CAPABILITIES.filter((right) => held.includes(right)),
      agents: agents.map((row) => ({
        id: row.agent_id,
        name: row.name,
        isActive: row.is_active,
        isOwn: row.is_own,
        ownerName: row.owner_name,
        rights: row.rights.map((right) => ({
          capability: right.capability,
          isOffered: right.offered,
          isHeldByOwner: right.held_by_owner,
        })),
        expiresAt: row.expires_at,
        updatedAt: row.updated_at,
        stoppedAt: row.stopped_at,
        stopCause: row.stop_cause,
      })),
      next: keyOf(next),
    });
  },
  { capability: AGENTS_CAPABILITY },
);
