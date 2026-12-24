import { getAuthContext, requireAuth } from "@asym/auth/context";

import { toErrorResponse } from "../shared/http-errors";
import { answerEndedStaffSession, readStaffSessionOf } from "./activity";
import { noStoreJson } from "./sign-in-answers";

const unavailable = () => noStoreJson({ code: "SESSION_UNAVAILABLE" }, 503);

export async function GET(request: Request) {
  try {
    const context = await getAuthContext(request);

    if (
      !context.isAuthenticated &&
      context.userId !== null &&
      (context.profileId === null ||
        context.assignmentDenial === "reader_error")
    ) {
      return unavailable();
    }

    if (context.assignmentDenial === "session_ended") {
      return await answerEndedStaffSession(request);
    }

    if (context.scopeRefused) {
      const { state } = await readStaffSessionOf(request);

      if (state === "unavailable") {
        return unavailable();
      }

      if (state === "expired") {
        return await answerEndedStaffSession(request);
      }
    }

    requireAuth(context);

    return noStoreJson({
      state: "live",
      isTenantAdmin: context.assignment?.isTenantAdmin === true,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
