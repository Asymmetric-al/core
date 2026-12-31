import {
  listSupportInboxes,
  readJsonBody,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { supportCommandPorts } from "@asym/api/admin/support-hub/conflict";
import { createSupportInbox } from "@asym/api/admin/support-hub/cover";
import { createSupportInboxSchema } from "@asym/api/admin/support-hub/schemas";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      const inboxes = await listSupportInboxes();

      return Response.json({ inboxes });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to list inboxes.");
    }
  });
}

export async function POST(request: Request) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, createSupportInboxSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      return Response.json(
        await createSupportInbox(supportCommandPorts(), body.body),
      );
    } catch (error) {
      return toApiErrorResponse(error, "Failed to add this inbox.");
    }
  });
}
