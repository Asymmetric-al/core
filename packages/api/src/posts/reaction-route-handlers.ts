import { NextResponse } from "next/server";

import { commandClient } from "./command-client";
import { postIdParamSchema } from "../schemas/posts";
import { CACHE_TAGS, revalidateTags } from "../shared/cache-tags";
import { ApiHttpError, ApiResponseContractError } from "../shared/http-errors";
import { parseRpcObject } from "../shared/parse-rpc-object";
import { withOperation } from "../shared/with-operation";

import type { NextRequest } from "next/server";

type MinistryUpdateReactionKind =
  | "like"
  | "unlike"
  | "pray"
  | "unpray"
  | "fire"
  | "unfire";

interface ReactionMutationConfig {
  kind: MinistryUpdateReactionKind;
  failureMessage: string;
}

export interface ReactionRouteConfig {
  apply: ReactionMutationConfig;
  remove: ReactionMutationConfig;
}

type ReactionParams = { params: Promise<{ postId: string }> };

type ReactionRouteHandler = (
  request: NextRequest,
  context: ReactionParams,
) => Promise<Response>;

type ReactionRpcPayload = {
  applied?: unknown;
};

function createReactionMutationHandler(
  config: ReactionMutationConfig,
): ReactionRouteHandler {
  const handler = withOperation<ReactionParams>(
    async ({ sessionClient, auth }, routeContext) => {
      if (!routeContext) {
        throw new ApiHttpError(400, "Missing post route parameters");
      }

      const { postId } = postIdParamSchema.parse(await routeContext.params);

      const { data, error } = await commandClient(sessionClient).rpc(
        "react_to_ministry_update",
        {
          p_tenant_id: auth.tenantId,
          p_post_id: postId,
          p_kind: config.kind,
        },
      );

      if (error) {
        if (error.code === "P0002") {
          throw new ApiHttpError(404, "Post not found");
        }

        if (error.code === "42501") {
          throw new ApiHttpError(403, "Forbidden");
        }

        if (error.code === "22023") {
          throw new ApiHttpError(400, error.message || "Invalid reaction");
        }

        throw new ApiResponseContractError(500, config.failureMessage);
      }

      const parsed = parseRpcObject<ReactionRpcPayload>(data);
      const applied = parsed?.applied === true;

      if (applied) {
        revalidateTags([CACHE_TAGS.post(postId)]);
      }

      return NextResponse.json({
        success: true,
        applied,
      });
    },
  );

  return (request, context) => handler(request, context);
}

export interface ReactionRouteHandlers {
  POST: ReactionRouteHandler;
  DELETE: ReactionRouteHandler;
}

export function createReactionRouteHandlers(
  config: ReactionRouteConfig,
): ReactionRouteHandlers {
  return {
    POST: createReactionMutationHandler(config.apply),
    DELETE: createReactionMutationHandler(config.remove),
  };
}
