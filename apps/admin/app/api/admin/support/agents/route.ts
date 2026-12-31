import {
  listSupportAgents,
  readJsonBody,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { supportCommandPorts } from "@asym/api/admin/support-hub/conflict";
import { setSupportAgent } from "@asym/api/admin/support-hub/cover";
import { setSupportAgentSchema } from "@asym/api/admin/support-hub/schemas";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      const agents = await listSupportAgents();

      return Response.json({ agents });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to list agents.");
    }
  });
}

export async function PATCH(request: Request) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, setSupportAgentSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      return Response.json(
        await setSupportAgent(supportCommandPorts(), body.body),
      );
    } catch (error) {
      return toApiErrorResponse(error, "Failed to change this support agent.");
    }
  });
}
