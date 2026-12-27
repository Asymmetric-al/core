import { NextResponse } from "next/server";

import { readTaskReceipt } from "./task-commands";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

type ReceiptParams = { params: Promise<{ key: string }> };

export const GET = withOperation<ReceiptParams>(
  async ({ sessionClient, auth }, routeContext) => {
    const params = await routeContext?.params;

    return NextResponse.json(
      await readTaskReceipt(
        { sessionClient, ...missionaryScope(auth) },
        params?.key ?? "",
      ),
    );
  },
  { roleClasses: ["missionary"] },
);
