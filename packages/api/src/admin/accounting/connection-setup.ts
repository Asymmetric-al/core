import { requestOrigin } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";
import { serverEnv } from "@asym/env";

import { coreSurfaceOrigin } from "../../shared/core-surface-origin";
import { QUICKBOOKS_CALLBACK_PATH } from "./connection-return";
import { createQuickBooksProvider } from "./quickbooks";

import type { OutsideBooks } from "./service";

export function outsideBooksFor(request: Request): OutsideBooks | null {
  const {
    QUICKBOOKS_CONNECT_ENABLED: enabled,
    QUICKBOOKS_ENVIRONMENT: environment,
    QUICKBOOKS_CLIENT_ID: clientId,
    QUICKBOOKS_CLIENT_SECRET: clientSecret,
    ACCOUNTING_CREDENTIAL_KEY: current,
    ACCOUNTING_CREDENTIAL_KEY_PREVIOUS: previous,
  } = serverEnv;

  const origin = coreSurfaceOrigin("admin");

  if (
    String(enabled) !== "true" ||
    !environment ||
    !clientId ||
    !clientSecret ||
    !current ||
    !origin ||
    requestOrigin(request) !== origin
  ) {
    return null;
  }

  return {
    provider: createQuickBooksProvider({
      clientId,
      clientSecret,
      environment,
      redirectUri: `${origin}${withAppBasePath(QUICKBOOKS_CALLBACK_PATH)}`,
    }),
    keys: { current, previous },
  };
}
