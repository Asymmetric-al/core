import { NextResponse } from "next/server";

import { readTaskCounts, taskCountsQuerySchema } from "./task-pages";
import { withOperation } from "../shared/with-operation";

export const GET = withOperation(
  async ({ request, sessionClient }) => {
    const query = taskCountsQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );

    return NextResponse.json(await readTaskCounts(sessionClient, query));
  },
  { roleClasses: ["missionary"] },
);
