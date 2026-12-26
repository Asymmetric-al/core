import { clientEnv, runtimeEnvFlags } from "@asym/env";
import * as Sentry from "@sentry/nextjs";

import {
  getSentryCompatibilityOptions,
  scrubInviteFragmentsDeep,
} from "./sentry-policy";

export function initSentry() {
  if (!clientEnv.NEXT_PUBLIC_SENTRY_DSN) {
    console.warn("Sentry DSN not configured");

    return;
  }

  Sentry.init({
    ...getSentryCompatibilityOptions(),
    dsn: clientEnv.NEXT_PUBLIC_SENTRY_DSN,
    environment: runtimeEnvFlags.NODE_ENV,
    tracesSampleRate: runtimeEnvFlags.NODE_ENV === "production" ? 0.1 : 1,
    debug: runtimeEnvFlags.NODE_ENV === "development",
    beforeSend(event, hint) {
      if (event.exception) {
        console.error("Sentry captured exception:", hint.originalException);
      }

      return scrubInviteFragmentsDeep(event);
    },
  });
}

export function setUserContext(userId: string, tenantId: string, role: string) {
  Sentry.setUser({
    id: userId,
  });
  Sentry.setTag("tenant_id", tenantId);
  Sentry.setTag("user_role", role);
}

export function clearUserContext() {
  Sentry.setUser(null);
}

export type SentryContextValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly SentryContextValue[]
  | { readonly [key: string]: SentryContextValue };

export function captureError(
  error: Error,
  context?: Record<string, SentryContextValue>,
  tags?: Record<string, string>,
  fingerprint?: string[],
) {
  Sentry.captureException(error, {
    extra: context,
    tags,
    fingerprint,
  });
}

export function captureMessage(
  message: string,
  level: Sentry.SeverityLevel = "info",
  context?: Record<string, SentryContextValue>,
) {
  Sentry.captureMessage(
    message,
    context === undefined ? level : { level, extra: context },
  );
}

export function captureWithoutRequest(capture: () => void) {
  Sentry.withScope((scope) => {
    scope.addEventProcessor((event) => {
      delete event.breadcrumbs;
      delete event.request;
      delete event.user;

      return event;
    });
    capture();
  });
}

export function startTransaction(name: string, op: string) {
  return Sentry.startInactiveSpan({ name, op });
}
