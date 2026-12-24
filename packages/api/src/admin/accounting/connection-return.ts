import { createHash } from "node:crypto";

import { requestOrigin } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";
import { NextResponse } from "next/server";

import { CONNECT_RESULT_PARAM } from "./connection-answer";

import type { ConnectResult } from "./connection-answer";
import type { NextRequest } from "next/server";

export const QUICKBOOKS_CALLBACK_PATH =
  "/api/admin/accounting/connection/quickbooks/callback";

export const stateOf = (address: string) =>
  new URL(address).searchParams.get("state");

export const scopeCookieName = (state: string | null) =>
  `asym-accounting-connect-${createHash("sha256")
    .update(state ?? "")
    .digest("hex")
    .slice(0, 16)}`;

export const scopeCookie = (request: NextRequest, state: string | null) => ({
  name: scopeCookieName(state),
  httpOnly: true,
  path: withAppBasePath(QUICKBOOKS_CALLBACK_PATH),
  sameSite: "lax" as const,
  secure: request.nextUrl.protocol === "https:",
});

export function leaveCallback(
  request: NextRequest,
  result: ConnectResult,
  prefix = "",
) {
  const path = `${prefix}/accounting?${CONNECT_RESULT_PARAM}=${result}`;

  const response = new NextResponse(null, {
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

  response.cookies.set({
    ...scopeCookie(request, stateOf(request.url)),
    value: "",
    maxAge: 0,
  });

  return response;
}
