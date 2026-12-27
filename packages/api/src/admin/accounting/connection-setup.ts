import { requestOrigin } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";
import { serverEnv } from "@asym/env";

import { coreSurfaceOrigin } from "../../shared/core-surface-origin";
import {
  QUICKBOOKS_CALLBACK_PATH,
  XERO_CALLBACK_PATH,
} from "./connection-return";
import { createQuickBooksProvider } from "./quickbooks";
import { createXeroProvider } from "./xero";

import type { AccountingProvider } from "./provider";
import type { OutsideBooks } from "./service";

const appOf = <App>(
  enabled: boolean | string | undefined,
  environment: "production" | "sandbox" | undefined,
  clientId: string | undefined,
  clientSecret: string | undefined,
  create: (app: {
    environment: "production" | "sandbox";
    clientId: string;
    clientSecret: string;
  }) => App,
) =>
  String(enabled) === "true" && environment && clientId && clientSecret
    ? [create({ environment, clientId, clientSecret })]
    : [];

export function outsideBooksFor(request: Request): OutsideBooks | null {
  const {
    ACCOUNTING_CREDENTIAL_KEY: current,
    ACCOUNTING_CREDENTIAL_KEY_PREVIOUS: previous,
  } = serverEnv;

  const origin = coreSurfaceOrigin("admin");

  if (!current || !origin || requestOrigin(request) !== origin) {
    return null;
  }

  const returnTo = (path: string) => `${origin}${withAppBasePath(path)}`;

  const providers: AccountingProvider[] = [
    ...appOf(
      serverEnv.QUICKBOOKS_CONNECT_ENABLED,
      serverEnv.QUICKBOOKS_ENVIRONMENT,
      serverEnv.QUICKBOOKS_CLIENT_ID,
      serverEnv.QUICKBOOKS_CLIENT_SECRET,
      (app) =>
        createQuickBooksProvider({
          ...app,
          redirectUri: returnTo(QUICKBOOKS_CALLBACK_PATH),
        }),
    ),
    ...appOf(
      serverEnv.XERO_CONNECT_ENABLED,
      serverEnv.XERO_ENVIRONMENT,
      serverEnv.XERO_CLIENT_ID,
      serverEnv.XERO_CLIENT_SECRET,
      (app) =>
        createXeroProvider({
          ...app,
          redirectUri: returnTo(XERO_CALLBACK_PATH),
        }),
    ),
  ];

  return providers.length > 0
    ? { providers, keys: { current, previous } }
    : null;
}
