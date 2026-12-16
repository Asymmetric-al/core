import { NextResponse } from "next/server";

import { getMissionaryPortalSnapshot } from "./service";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

export const GET = withOperation(
  async ({ sessionClient, auth }) => {
    const portal = await getMissionaryPortalSnapshot({
      sessionClient,
      ...missionaryScope(auth),
      assignment: auth.assignment,
    });

    return NextResponse.json({ portal });
  },
  { roleClasses: ["missionary"] },
);

export { GET as recurringSupportGET } from "./recurring-support";
