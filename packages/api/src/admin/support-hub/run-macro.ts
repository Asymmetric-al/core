import { z } from "zod";

import { supportRouteServices } from "./route-services";
import { runSupportMacroOnServer } from "./mutations/run-macro";
import {
  readJsonBody,
  resolveCurrentSupportAgentId,
  toApiErrorResponse,
  withSupportHubAccess,
} from "./route-helpers";

const runMacroSchema = z.object({
  conversationId: z.string().min(1),
  macroId: z.string().min(1),
});

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  return await withSupportHubAccess(request, async (ctx) => {
    const body = await readJsonBody(request, runMacroSchema);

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

      const { adapter: supportHubAdapter } = supportRouteServices();

      const result = supportHubAdapter.macros.run
        ? await supportHubAdapter.macros.run({
            conversationId: body.body.conversationId,
            macroId: body.body.macroId,
          })
        : await runSupportMacroOnServer(
            {
              ...body.body,
              authorAgentId:
                (await resolveCurrentSupportAgentId(ctx)) ?? undefined,
            },
            supportHubAdapter,
          );

      return Response.json({ result });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to run macro.");
    }
  });
}
