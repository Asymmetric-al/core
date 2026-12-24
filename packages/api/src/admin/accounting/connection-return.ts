import { requestOrigin } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";
import { NextResponse } from "next/server";

import { CONNECT_RESULT_PARAM } from "./connection-answer";

import type { ConnectResult } from "./connection-answer";
import type { NextRequest } from "next/server";

export const QUICKBOOKS_CALLBACK_PATH =
  "/api/admin/accounting/connection/quickbooks/callback";

export function leaveCallback(
  request: NextRequest,
  result: ConnectResult,
  prefix = "",
) {
  const path = `${prefix}/accounting?${CONNECT_RESULT_PARAM}=${result}`;

  return new NextResponse(null, {
    status: 303,
    headers: {
      "Cache-Control": "private, no-store",
      Location: new URL(
        withAppBasePath(path),
        requestOrigin(request) ?? request.nextUrl.origin,
      ).toString(),
      "Referrer-Policy": "no-referrer",
    },
  });
}
