import {
  listUnassignedSupportConversations,
  toApiErrorResponse,
  withSupportHubAccess,
} from "@asym/api/admin/support-hub";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      return Response.json(
        await listUnassignedSupportConversations(
          new URL(request.url).searchParams,
        ),
      );
    } catch (error) {
      return toApiErrorResponse(
        error,
        "Failed to list unassigned conversations.",
      );
    }
  });
}
