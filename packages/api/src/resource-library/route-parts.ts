import { z } from "zod";

import { NO_STORE, failed, refuse } from "../starting-guide/refusals";
import { createResourceLibraryService } from "./service";

import { NextResponse } from "next/server";
import type {
  OperationContext,
  OperationRouteContext,
} from "../shared/with-operation";
import type { ReadResult } from "./service";

export const libraryService = ({
  auth,
  requestId,
  sessionClient,
}: OperationContext) =>
  createResourceLibraryService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export async function resourceIdOf(routeContext?: OperationRouteContext) {
  const params = await routeContext?.params;

  return z.uuid().safeParse(params?.resourceId).data ?? null;
}

export const notPermitted = () =>
  refuse(404, "not_permitted_or_not_found", "The resource wasn’t found.");

export function answerRead<Answer extends object>(
  result: ReadResult<Answer>,
  operation: string,
  project: (answer: Answer) => object = (answer) => answer,
) {
  if (result.outcome === "not_permitted") {
    return notPermitted();
  }

  if (result.outcome === "unavailable") {
    return failed(
      operation,
      result.cause,
      "The resources couldn’t be read. Try again.",
    );
  }

  return NextResponse.json(project(result.answer), { headers: NO_STORE });
}
