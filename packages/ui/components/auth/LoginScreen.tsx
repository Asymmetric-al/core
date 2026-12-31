"use client";

import {
  readSessionUser,
  runSessionChangeCleanups,
} from "@asym/auth/client-session";
import {
  getDefaultPostLoginPathForApp,
  getDemoRoleForApp,
  safeNextParam,
} from "@asym/auth/demo-login";
import type { AppId } from "@asym/auth/demo-login";
import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import type { SessionEndReason } from "@asym/database/session-end";
import {
  fetchJsonResult,
  isJsonObject,
  readJsonBody,
} from "@asym/lib/http/fetch-result";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { hasCodeText, hasErrorText, isOkBody } from "../../lib/api-body";
import { AuthShell } from "./auth-primitives";
import { DemoOnlyLoginCard } from "./DemoOnlyLoginCard";
import { FullLoginCard } from "./FullLoginCard";

import type { AppRole } from "@asym/auth/roles";
import type { FetchJsonValue } from "@asym/lib/http/fetch-result";
import type { QueryCache } from "@tanstack/react-query";

export interface LoginScreenProps {
  appId: AppId;
  nextPath: string | null;
  demoOnly: boolean;
  title?: string;
  subtitle?: string;
  registerHref?: string;
  /** Null hides the link where password reset is not offered. */
  forgotPasswordHref?: string | null;
  accountAddressHref?: string | null;
  showRegisterLink?: boolean;
  /** Shown in place of the register link when there is no self sign-up. */
  accountNote?: React.ReactNode;
  endReason?: SessionEndReason | null;
}

const END_NOTICE: Record<SessionEndReason, string> = {
  expired: "Your session ended for security. Sign in again to continue.",
  signed_out:
    "You signed out in this browser. Unsaved changes on open pages were not kept.",
};

function resolveDemoAvailability(payload: FetchJsonValue, role: AppRole) {
  if (!isJsonObject(payload)) {
    return false;
  }

  const roles = payload.roles ?? payload.availableRoles;

  return isJsonObject(roles) && roles[role] === true;
}

const SIGN_IN_FALLBACK = "Unable to sign in.";

const CREDENTIAL_REFUSALS = new Set(["SIGN_IN_REFUSED", "SIGN_IN_INVALID"]);

interface SignInRefusal {
  message: string;
  credentials: boolean;
}

async function signInThroughCore(
  email: string,
  password: string,
): Promise<SignInRefusal | null> {
  try {
    const response = await ownApiFetch("/api/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });

    const { ok, body } = await readJsonBody(response);

    if (ok && isOkBody(body)) {
      return null;
    }

    return {
      message:
        hasErrorText(body) && body.error.trim() ? body.error : SIGN_IN_FALLBACK,
      credentials: hasCodeText(body) && CREDENTIAL_REFUSALS.has(body.code),
    };
  } catch {
    return { message: SIGN_IN_FALLBACK, credentials: false };
  }
}

const SESSION_KEY = ["auth", "session-existing"];
const DEMO_STALE_TIME = 60_000;

interface DemoAvailabilitySnapshot {
  initialData?: boolean;
  initialDataUpdatedAt?: number;
}

function loginRemovals(
  cache: QueryCache,
  demoHash: string,
  sessionHash: string,
) {
  let snapshot: DemoAvailabilitySnapshot = {};

  return {
    getSnapshot: () => snapshot,
    subscribe: (notify: () => void) =>
      cache.subscribe(({ type, query }) => {
        if (type !== "removed") {
          return;
        }

        if (query.queryHash === sessionHash) {
          snapshot = { ...snapshot };
        } else if (query.queryHash === demoHash) {
          const { status, fetchStatus, dataUpdatedAt } = query.state;
          const data: unknown = query.state.data;

          snapshot =
            status === "success" &&
            fetchStatus === "idle" &&
            !query.isStaleByTime(DEMO_STALE_TIME) &&
            (data === true || data === false)
              ? { initialData: data, initialDataUpdatedAt: dataUpdatedAt }
              : {};
        } else {
          return;
        }

        notify();
      }),
  };
}

function useLoginReads(role: AppRole, demoOnly: boolean) {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const demoKey = ["auth", "demo-availability", role];
  const demoHash = client.defaultQueryOptions({ queryKey: demoKey }).queryHash;

  const sessionHash = client.defaultQueryOptions({
    queryKey: SESSION_KEY,
  }).queryHash;

  const removals = React.useMemo(
    () => loginRemovals(cache, demoHash, sessionHash),
    [cache, demoHash, sessionHash],
  );

  const previous = React.useSyncExternalStore(
    removals.subscribe,
    removals.getSnapshot,
    removals.getSnapshot,
  );

  const availability = useQuery({
    queryKey: demoKey,
    enabled: !demoOnly,
    staleTime: DEMO_STALE_TIME,
    ...previous,
    queryFn: async () => {
      const result = await fetchJsonResult("/api/auth/demo-account", {
        method: "GET",
        cache: "no-store",
      });

      if (result.ok) {
        return resolveDemoAvailability(result.data, role);
      }

      if (result.error.kind === "http") {
        return false;
      }

      throw result.error.cause;
    },
  });

  const session = useQuery({
    queryKey: SESSION_KEY,
    staleTime: 0,
    queryFn: () => readSessionUser().catch(() => null),
  });

  return {
    isDemoEnabled: availability.isSuccess && availability.data,
    existingUser: session.data,
  };
}

export function LoginScreen({
  appId,
  nextPath,
  demoOnly,
  title = "Sign in",
  subtitle = "Sign in to continue",
  registerHref = "/register",
  forgotPasswordHref = "/forgot-password",
  accountAddressHref,
  showRegisterLink = true,
  accountNote,
  endReason,
}: LoginScreenProps) {
  const notice = endReason ? END_NOTICE[endReason] : null;
  const router = useTenantRouter();
  const demoRole = getDemoRoleForApp(appId);
  const defaultPostLoginPath = getDefaultPostLoginPathForApp(appId);
  const sanitizedNextPath = safeNextParam(nextPath);

  const targetPath = React.useMemo(
    () => sanitizedNextPath ?? defaultPostLoginPath,
    [defaultPostLoginPath, sanitizedNextPath],
  );

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [editedSinceSubmit, setEditedSinceSubmit] = React.useState(false);
  const [error, setError] = React.useState<SignInRefusal | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const submissionInFlight = React.useRef(false);
  const [isDemoSubmitting, setIsDemoSubmitting] = React.useState(false);

  const { isDemoEnabled, existingUser } = useLoginReads(demoRole, demoOnly);

  React.useEffect(() => {
    if (!existingUser) {
      return;
    }

    router.replace(targetPath);
    router.refresh();
  }, [existingUser, router, targetPath]);

  const handleDemoLogin = React.useCallback(async () => {
    setError(null);
    setIsDemoSubmitting(true);

    try {
      const response = await ownApiFetch("/api/auth/demo-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: demoRole }),
      });

      const { ok, body: payload } = await readJsonBody(response);

      if (!ok || !isOkBody(payload)) {
        throw new Error(
          hasErrorText(payload) ? payload.error : "Demo login unavailable.",
        );
      }

      runSessionChangeCleanups();
      router.replace(targetPath);
      router.refresh();
    } catch (error_) {
      setError({
        message:
          error_ instanceof Error && error_.message.trim()
            ? error_.message
            : "Demo login unavailable.",
        credentials: false,
      });
    } finally {
      setIsDemoSubmitting(false);
    }
  }, [demoRole, router, targetPath]);

  const handleFullLogin = React.useCallback(
    async (event: React.SubmitEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (submissionInFlight.current) {
        return;
      }

      submissionInFlight.current = true;
      setEditedSinceSubmit(false);
      setError(null);
      setIsSubmitting(true);

      try {
        const refusal = await signInThroughCore(email, password);

        if (refusal === null) {
          runSessionChangeCleanups();
          router.replace(targetPath);
          router.refresh();
        } else {
          setError(refusal);
        }
      } finally {
        submissionInFlight.current = false;
        setIsSubmitting(false);
      }
    },
    [email, password, router, targetPath],
  );

  return (
    <AuthShell>
      {demoOnly ? (
        <DemoOnlyLoginCard
          title={title}
          subtitle={subtitle}
          buttonLabel="Demo access"
          isLoading={isDemoSubmitting}
          error={error?.message}
          notice={notice}
          onDemoLogin={handleDemoLogin}
        />
      ) : (
        <FullLoginCard
          title={title}
          subtitle={subtitle}
          email={email}
          password={password}
          isLoading={isSubmitting}
          error={error?.message}
          invalidCredentials={error?.credentials && !editedSinceSubmit}
          demoEnabled={isDemoEnabled}
          demoLoading={isDemoSubmitting}
          registerHref={registerHref}
          forgotPasswordHref={forgotPasswordHref}
          accountAddressHref={accountAddressHref}
          showRegisterLink={showRegisterLink}
          accountNote={accountNote}
          notice={notice}
          onEmailChange={(value) => {
            setEmail(value);
            setEditedSinceSubmit(true);
          }}
          onPasswordChange={(value) => {
            setPassword(value);
            setEditedSinceSubmit(true);
          }}
          onSubmit={handleFullLogin}
          onDemoLogin={handleDemoLogin}
        />
      )}
    </AuthShell>
  );
}
