import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { getMissionaryPortalSnapshot } from "./service";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

export function createPortalGet(readAuth = getAuthContext) {
  return withOperation(
    async ({ sessionClient, auth }) => {
      const portal = await getMissionaryPortalSnapshot({
        sessionClient,
        ...missionaryScope(auth),
        assignment: auth.assignment,
        loginEmail: auth.email,
      });

      return NextResponse.json({ portal });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

export const GET = createPortalGet();

export { GET as recurringSupportGET } from "./recurring-support";

export { GET as partnerGiftsGET } from "./partner-gifts";
