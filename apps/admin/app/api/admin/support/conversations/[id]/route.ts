import {
  getSupportConversation,
  missingSupportConversation,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    try {
      const { id } = await context.params;
      const conversation = await getSupportConversation(id);

      if (!conversation) {
        return await missingSupportConversation(id);
      }

      return Response.json({ conversation });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load conversation.");
    }
  });
}
