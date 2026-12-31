import {
  CHECK_IN_MAX_CHARACTERS,
  CHECK_IN_MAX_REQUEST_BYTES,
} from "@asym/database/check-in/answer";
import { NextResponse } from "next/server";

import { createCheckInService } from "../check-in/service";
import { readJsonWithin } from "../shared/json-within";
import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed, refuse } from "../starting-guide/refusals";

import type { CheckInRead } from "../check-in/service";

const MISSIONARY = { roleClasses: ["missionary"] } as const;

const notPermitted = () =>
  refuse(404, "not_permitted_or_not_found", "The check-in wasn’t found.");

function answer<Answer extends object>(
  result: CheckInRead<Answer>,
  operation: string,
) {
  if (result.outcome === "found") {
    return NextResponse.json(result.answer, { headers: NO_STORE });
  }

  return result.outcome === "not_permitted"
    ? notPermitted()
    : failed(
        operation,
        result.cause,
        "Your check-in couldn’t be read. Try again.",
      );
}

export const GET = withOperation(
  async ({ auth, sessionClient }) =>
    answer(
      await createCheckInService(auth.tenantId, sessionClient).read(),
      "missionary.check_in.read",
    ),
  MISSIONARY,
);

export const GET_ENTRY = withOperation(
  async ({ auth, sessionClient }) =>
    answer(
      await createCheckInService(auth.tenantId, sessionClient).entry(),
      "missionary.check_in.entry",
    ),
  MISSIONARY,
);

const REFUSALS = {
  not_offered: [409, "Check-ins aren’t available right now."],
  too_long: [
    400,
    `A check-in holds at most ${CHECK_IN_MAX_CHARACTERS.toLocaleString("en-US")} characters.`,
  ],
  invalid: [400, "This text has a character that can’t be saved."],
} as const;

export const PUT = withOperation(async ({ auth, request, sessionClient }) => {
  const result = await createCheckInService(auth.tenantId, sessionClient).save(
    await readJsonWithin(request, CHECK_IN_MAX_REQUEST_BYTES),
  );

  if (result.outcome === "ready") {
    return NextResponse.json(
      { state: "ready", revision: result.revision },
      { headers: NO_STORE },
    );
  }

  if (result.outcome === "saved") {
    return NextResponse.json(
      {
        keptDays: result.keptDays,
        draft: result.draft,
        blankRevision: result.blankRevision,
      },
      { headers: NO_STORE },
    );
  }

  if (result.outcome === "conflict") {
    return NextResponse.json(
      {
        code: result.outcome,
        error: "This check-in was changed somewhere else.",
        operationId: result.operationId,
        keptDays: result.keptDays,
        draft: result.draft,
        blankRevision: result.blankRevision,
      },
      { status: 409, headers: NO_STORE },
    );
  }

  if (result.outcome === "not_permitted") {
    return notPermitted();
  }

  if (result.outcome === "unavailable") {
    return failed(
      "missionary.check_in.save",
      result.cause,
      "Your check-in couldn’t be saved. Try again.",
    );
  }

  const [status, message] = REFUSALS[result.outcome];

  return refuse(status, result.outcome, message);
}, MISSIONARY);
