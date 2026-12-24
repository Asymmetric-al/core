import { createHash } from "node:crypto";

import { requestOrigin } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";
import { NextResponse } from "next/server";

import {
  CONNECT_PROVIDER_PARAM,
  CONNECT_RESULT_PARAM,
} from "./connection-answer";

import type { ConnectResult, ConnectionProvider } from "./connection-answer";
import type { NextRequest } from "next/server";

export const QUICKBOOKS_CALLBACK_PATH =
  "/api/admin/accounting/connection/quickbooks/callback";

export const XERO_CALLBACK_PATH =
  "/api/admin/accounting/connection/xero/callback";

const CALLBACK_PATHS: Record<ConnectionProvider, string> = {
  quickbooks_online: QUICKBOOKS_CALLBACK_PATH,
  xero: XERO_CALLBACK_PATH,
};

export const returningFrom = (
  request: NextRequest,
): ConnectionProvider | null => {
  switch (request.nextUrl.pathname) {
    case QUICKBOOKS_CALLBACK_PATH: {
      return "quickbooks_online";
    }

    case XERO_CALLBACK_PATH: {
      return "xero";
    }

    default: {
      return null;
    }
  }
};

export const stateOf = (address: string) =>
  new URL(address).searchParams.get("state");

export const scopeCookieName = (state: string | null) =>
  `asym-accounting-connect-${createHash("sha256")
    .update(state ?? "")
    .digest("hex")
    .slice(0, 16)}`;

export const scopeCookie = (
  request: NextRequest,
  state: string | null,
  provider: ConnectionProvider,
) => ({
  name: scopeCookieName(state),
  httpOnly: true,
  path: withAppBasePath(CALLBACK_PATHS[provider]),
  sameSite: "lax" as const,
  secure: request.nextUrl.protocol === "https:",
});

export function leaveCallback(
  request: NextRequest,
  result: ConnectResult,
  provider: ConnectionProvider,
  prefix = "",
) {
  const query = new URLSearchParams({ [CONNECT_RESULT_PARAM]: result });

  if (provider === "xero") {
    query.set(CONNECT_PROVIDER_PARAM, provider);
  }

  const path = `${prefix}/accounting?${query}`;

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
    ...scopeCookie(request, stateOf(request.url), provider),
    value: "",
    maxAge: 0,
  });

  return response;
}
