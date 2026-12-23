import { NextResponse } from "next/server";

import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, notPermitted } from "../starting-guide/refusals";
import { createStartingGuideService } from "../starting-guide/service";

import type {
  GuideEntryAnswer,
  OfferedGuideAnswer,
} from "../starting-guide/answer";

function reader(
  operation: string,
  project: (
    answer: OfferedGuideAnswer,
  ) => OfferedGuideAnswer | GuideEntryAnswer,
) {
  return withOperation(
    async ({ auth, requestId, sessionClient }) => {
      const result = await createStartingGuideService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).readOffered();

      if (result.outcome === "not_permitted") {
        return notPermitted();
      }

      if (result.outcome === "unavailable") {
        return failed(
          operation,
          result.cause,
          "The guide couldn’t be read. Try again.",
        );
      }

      return NextResponse.json(project(result.answer), { headers: NO_STORE });
    },
    { roleClasses: ["missionary"] },
  );
}

export const GET = reader("missionary.starting_guide.read", (answer) => answer);

export const GET_ENTRY = reader("missionary.starting_guide.entry", (answer) =>
  answer.state === "offered"
    ? { state: "offered", title: answer.guide.title }
    : answer,
);
