import {
  deleteSupportAutomationRule,
  readJsonBody,
  withSupportHubAccess,
  saveSupportAutomationRule,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { saveAutomationRuleSchema } from "@asym/api/admin/support-hub/schemas";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    const { id } = await context.params;
    const body = await readJsonBody(request, saveAutomationRuleSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      const automationRule = await saveSupportAutomationRule({
        ...body.body,
        id,
      });

      return Response.json({ automationRule });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to update automation rule.");
    }
  });
}

export async function DELETE(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async () => {
    try {
      const { id } = await context.params;
      await deleteSupportAutomationRule(id);

      return new Response(null, { status: 204 });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to delete automation rule.");
    }
  });
}
