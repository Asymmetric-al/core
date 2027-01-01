import {
  toApiErrorResponse,
  withSupportHubAccess,
} from "@asym/api/admin/support-hub";
import { readSupportCover } from "@asym/api/admin/support-hub/cover";
import { supportCommandPorts } from "@asym/api/admin/support-hub/conflict";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      return Response.json(await readSupportCover(supportCommandPorts()));
    } catch (error) {
      return toApiErrorResponse(
        error,
        "Failed to load who covers the inboxes.",
      );
    }
  });
}
