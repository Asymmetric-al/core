import {
  readJsonBody,
  toApiErrorResponse,
  withSupportHubAccess,
} from "@asym/api/admin/support-hub";
import { saveInboxCover } from "@asym/api/admin/support-hub/cover";
import { supportCommandPorts } from "@asym/api/admin/support-hub/conflict";
import { saveInboxCoverSchema } from "@asym/api/admin/support-hub/schemas";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, saveInboxCoverSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      const { id } = await context.params;

      return Response.json(
        await saveInboxCover(supportCommandPorts(), id, body.body),
      );
    } catch (error) {
      return toApiErrorResponse(error, "Failed to save who covers this inbox.");
    }
  });
}
