import {
  readJsonBody,
  toApiErrorResponse,
  withSupportHubAccess,
} from "@asym/api/admin/support-hub";
import { supportCommandPorts } from "@asym/api/admin/support-hub/conflict";
import { recordSupportRequest } from "@asym/api/admin/support-hub/recorded-request";
import { recordSupportRequestSchema } from "@asym/api/admin/support-hub/schemas";

export async function POST(request: Request) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, recordSupportRequestSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      return Response.json(
        await recordSupportRequest(supportCommandPorts(), body.body),
      );
    } catch (error) {
      return toApiErrorResponse(error, "Failed to record this request.");
    }
  });
}
