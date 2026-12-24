import { NextResponse } from "next/server";

import { withOperation } from "../shared/with-operation";
import {
  answerRead,
  libraryService,
  resourceIdOf,
} from "../resource-library/route-parts";
import { NO_STORE } from "../starting-guide/refusals";

import type {
  OfferedResourceAnswer,
  ResourcesEntryAnswer,
} from "../resource-library/answer";

const ACCESS = { roleClasses: ["missionary"] } as const;

const NOT_AVAILABLE: OfferedResourceAnswer = { state: "not_available" };

export const GET = withOperation(async (operation) => {
  const { searchParams } = operation.request.nextUrl;

  return answerRead(
    await libraryService(operation).findOffered({
      search: searchParams.get("q"),
      category: searchParams.get("category"),
      after: searchParams.get("after"),
    }),
    "missionary.resource_library.find",
  );
}, ACCESS);

export const GET_ENTRY = withOperation(
  async (operation) =>
    answerRead(
      await libraryService(operation).findOffered({
        search: null,
        category: null,
        after: null,
        limit: 1,
      }),
      "missionary.resource_library.entry",
      ({ offered }): ResourcesEntryAnswer => ({
        state: offered ? "offered" : "not_offered",
      }),
    ),
  ACCESS,
);

export const GET_ONE = withOperation(async (operation) => {
  const resourceId = await resourceIdOf(operation.routeContext);

  return resourceId
    ? answerRead(
        await libraryService(operation).openOffered(resourceId),
        "missionary.resource_library.open",
      )
    : NextResponse.json(NOT_AVAILABLE, { headers: NO_STORE });
}, ACCESS);
