import {
  readJsonBody,
  withSupportHubAccess,
  snoozeSupportConversation,
  toApiErrorResponse,
  unsnoozeSupportConversation,
} from "@asym/api/admin/support-hub";
import { snoozeConversationSchema } from "@asym/api/admin/support-hub/schemas";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, snoozeConversationSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      const { id } = await context.params;

      if (body.body.conversationId !== id) {
        return Response.json(
          { error: "conversationId mismatch." },
          { status: 422 },
        );
      }

      const conversation = await snoozeSupportConversation(body.body);

      return Response.json({ conversation });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to snooze conversation.");
    }
  });
}

export async function DELETE(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    try {
      const { id } = await context.params;

      const conversation = await unsnoozeSupportConversation({
        conversationId: id,
      });

      return Response.json({ conversation });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to unsnooze conversation.");
    }
  });
}
