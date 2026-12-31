import {
  readJsonBody,
  toApiErrorResponse,
  withSupportHubAccess,
} from "@asym/api/admin/support-hub";
import {
  readReplyDesk,
  saveReplyDraft,
  sendPreparedReply,
} from "@asym/api/admin/support-hub/reply-mail";
import { replyMailPorts } from "@asym/api/admin/support-hub/reply-mail-ports";
import {
  MAX_REPLY_REQUEST_BYTES,
  saveReplyDraftSchema,
  sendPreparedReplySchema,
} from "@asym/api/admin/support-hub/schemas";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async (access) => {
    try {
      const { id } = await context.params;

      return Response.json(await readReplyDesk(replyMailPorts(access), id));
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load the reply.");
    }
  });
}

export async function PATCH(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async (access) => {
    const body = await readJsonBody(request, saveReplyDraftSchema, {
      maxBytes: MAX_REPLY_REQUEST_BYTES,
    });

    if (!body.ok) {
      return body.response;
    }

    try {
      const { id } = await context.params;

      return Response.json(
        await saveReplyDraft(replyMailPorts(access), id, body.body),
      );
    } catch (error) {
      return toApiErrorResponse(error, "Failed to save the draft.");
    }
  });
}

export async function POST(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async (access) => {
    const body = await readJsonBody(request, sendPreparedReplySchema, {
      maxBytes: MAX_REPLY_REQUEST_BYTES,
    });

    if (!body.ok) {
      return body.response;
    }

    try {
      const { id } = await context.params;

      const message = await sendPreparedReply(
        replyMailPorts(access),
        id,
        body.body,
      );

      return Response.json({ message }, { status: 201 });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to send the reply.");
    }
  });
}
