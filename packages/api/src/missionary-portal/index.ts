import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { getMissionaryPortalSnapshot } from "./service";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

const OMIT_TASK_CARDS = "x-asym-omit-task-cards";

export function createPortalGet(readAuth = getAuthContext) {
  return withOperation(
    async ({ request, sessionClient, auth }) => {
      const portal = await getMissionaryPortalSnapshot({
        sessionClient,
        ...missionaryScope(auth),
        assignment: auth.assignment,
        loginEmail: auth.email,
        omitTaskCards: request.headers.get(OMIT_TASK_CARDS) === "1",
      });

      return NextResponse.json(
        { portal },
        { headers: { Vary: OMIT_TASK_CARDS } },
      );
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

export const GET = createPortalGet();

export { GET as recurringSupportGET } from "./recurring-support";

export { GET as partnerGiftsGET } from "./partner-gifts";
