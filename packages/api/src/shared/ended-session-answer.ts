import { endedByTimeLimit } from "@asym/auth/staff-session";

import {
  answerReachedTimeLimit,
  readStaffSessionOf,
  signedOut,
} from "../auth/activity";
import { databaseRefused } from "./request-session-client";

export async function orEndedSession<Answer extends Response>(
  request: Request,
  answer: Answer,
) {
  if (answer.status !== 403 || !databaseRefused(request)) {
    return answer;
  }

  try {
    const session = await readStaffSessionOf(request);

    if (session.state !== "expired") {
      return answer;
    }

    return endedByTimeLimit(session)
      ? await answerReachedTimeLimit(request)
      : signedOut();
  } catch {
    return answer;
  }
}
