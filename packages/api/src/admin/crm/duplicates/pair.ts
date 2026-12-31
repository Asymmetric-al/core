import { getAuthContext } from "@asym/auth/context";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiHttpError } from "../../../shared/api-http-error";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";
import { DUPLICATE_PAIR_NOT_FOUND_MESSAGE, getDuplicatePair } from "./service";

const pairIdParamSchema = z.string().min(1);

export function createDuplicatePairGet(readAuth: typeof getAuthContext) {
  return withOperation(
    async ({ auth, requestId, routeContext, sessionClient }) => {
      try {
        const resolved = routeContext?.params
          ? await routeContext.params
          : undefined;

        const parsedPairId = pairIdParamSchema.safeParse(resolved?.pairId);

        if (!parsedPairId.success) {
          throw new ApiHttpError(404, DUPLICATE_PAIR_NOT_FOUND_MESSAGE);
        }

        return NextResponse.json(
          await getDuplicatePair(
            sessionClient,
            auth.tenantId,
            parsedPairId.data,
          ),
          { headers: SESSION_CACHE_HEADERS },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to load possible duplicate pair.",
          requestId,
        );
      }
    },
    { capability: "admin.crm.manage", roleClasses: ["staff"] },
    { readAuth },
  );
}

export const GET = createDuplicatePairGet(getAuthContext);
