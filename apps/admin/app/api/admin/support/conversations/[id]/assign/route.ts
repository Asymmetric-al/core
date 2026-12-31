import {
  assignSupportConversation,
  readJsonBody,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { assignmentOutdated } from "@asym/api/admin/support-hub/conflict";
import { assignConversationBodySchema } from "@asym/api/admin/support-hub/schemas";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, assignConversationBodySchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      const { id } = await context.params;

      if (!body.body) {
        throw assignmentOutdated();
      }

      if (body.body.conversationId !== id) {
        return Response.json(
          { error: "conversationId mismatch." },
          { status: 422 },
        );
      }

      const conversation = await assignSupportConversation(body.body);

      return Response.json({ conversation });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to assign conversation.");
    }
  });
}
