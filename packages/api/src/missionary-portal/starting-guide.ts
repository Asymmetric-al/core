import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import {
  NO_STORE,
  failed,
  notPermitted,
  refuse,
} from "../starting-guide/refusals";
import { createStartingGuideService } from "../starting-guide/service";

import type {
  GuideEntryAnswer,
  OfferedGuideAnswer,
} from "../starting-guide/answer";
import type { GuideInvitationResult } from "../starting-guide/service";

const MISSIONARY = { roleClasses: ["missionary"] } as const;

function answerInvitation(
  result: GuideInvitationResult,
  operation: string,
  message: string,
) {
  if (result.outcome === "found") {
    return NextResponse.json(result.answer, { headers: NO_STORE });
  }

  if (result.outcome === "invalid") {
    return refuse(
      400,
      result.outcome,
      "Say whether the invitation is hidden or shown.",
    );
  }

  return result.outcome === "not_permitted"
    ? notPermitted()
    : failed(operation, result.cause, message);
}

function reader(
  operation: string,
  project: (
    answer: OfferedGuideAnswer,
  ) => OfferedGuideAnswer | GuideEntryAnswer,
) {
  return withOperation(async ({ auth, requestId, sessionClient }) => {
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
  }, MISSIONARY);
}

export const GET = reader("missionary.starting_guide.read", (answer) => answer);

export const GET_ENTRY = reader("missionary.starting_guide.entry", (answer) =>
  answer.state === "offered"
    ? { state: "offered", title: answer.guide.title }
    : answer,
);

export const GET_INVITATION = withOperation(
  async ({ auth, requestId, sessionClient }) =>
    answerInvitation(
      await createStartingGuideService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).readInvitation(),
      "missionary.starting_guide.read_invitation",
      "Your choice for Home couldn’t be read. Try again.",
    ),
  MISSIONARY,
);

export const PUT_INVITATION = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerInvitation(
      await createStartingGuideService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).setInvitation(await ensureJsonBody(request)),
      "missionary.starting_guide.set_invitation",
      "Your choice for Home couldn’t be saved. Try again.",
    ),
  MISSIONARY,
);
