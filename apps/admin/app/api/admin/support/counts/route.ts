import {
  countSupportConversations,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      return Response.json({ counts: await countSupportConversations() });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to compute counts.");
    }
  });
}
