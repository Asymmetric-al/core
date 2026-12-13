"use client";

import { loadDocument, withAppBasePath } from "@asym/database/document-reload";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient } from "@asym/database/providers";
import { SCOPE_REFUSED_HEADER } from "@asym/database/request-scope-headers";

import { signOutOnServer as defaultSignOutOnServer } from "./client-signout";
import type { ServerSignOutResult } from "./client-signout";
import { markSharedBrowserSessionChange } from "./clipboard-reset";

import type { SessionProfile, SessionUser } from "./session-profile";

const DEFAULT_SIGN_OUT_ERROR = "Unable to sign out. Please try again.";
const DEFAULT_SIGN_OUT_REDIRECT = "/login";

export interface ClientAuthState {
  user: SessionUser | null;
  profile: SessionProfile | null;
  loading: boolean;
}

export type ReadSessionUser = () => Promise<SessionUser | null>;

export interface SubscribeToClientAuthStateOptions {
  includeProfile?: boolean;
  logger?: Pick<Console, "warn">;
}

export interface SignOutClientSessionOptions {
  logger?: Pick<Console, "warn">;
  notify?: (message: string) => void;
  redirect?: (href: string) => void;
  redirectTo?: string;
  signOutOnServer?: () => Promise<ServerSignOutResult>;
}

export type SignOutClientSessionResult =
  | { ok: true; redirected: boolean }
  | { ok: false; message: string; redirected: false };

let queryCacheUserId: string | null | undefined;
let queryCacheSignal: string | null | undefined;
const sessionCleanup = new Set<() => () => boolean | void>();

export function registerClientSessionCleanup(
  captureCleanup: () => () => boolean | void,
) {
  sessionCleanup.add(captureCleanup);

  return () => {
    sessionCleanup.delete(captureCleanup);
  };
}

const sessionChangeCleanup = new Set<() => void>();

export function registerSessionChangeCleanup(cleanup: () => void) {
  sessionChangeCleanup.add(cleanup);

  return () => {
    sessionChangeCleanup.delete(cleanup);
  };
}

export function runSessionChangeCleanups() {
  markSharedBrowserSessionChange();
  clearScopedBrowserStorage({ reloadClaims: "crossing" });

  for (const cleanup of [...sessionChangeCleanup]) {
    cleanup();
  }
}

const sessionEndCleanup = new Set<() => void>();

export function registerSessionEndCleanup(cleanup: () => void) {
  sessionEndCleanup.add(cleanup);

  return () => {
    sessionEndCleanup.delete(cleanup);
  };
}

export function runSessionEndCleanups() {
  for (const cleanup of [...sessionEndCleanup]) {
    cleanup();
  }
}

function createSignedOutState(): ClientAuthState {
  return { user: null, profile: null, loading: false };
}

function clearClientQueryCache(logger: Pick<Console, "warn">) {
  try {
    getQueryClient().clear();
  } catch (error) {
    logger.warn("[auth] query cache cleanup failed", error);
  }
}

type SessionReadOutcome =
  | { kind: "authenticated"; state: ClientAuthState }
  | { kind: "signed_out"; state: ClientAuthState }
  | { kind: "unavailable"; state: ClientAuthState };

function isolateQueryCacheForOutcome(
  outcome: SessionReadOutcome,
  logger: Pick<Console, "warn">,
  previousSignal: string | null | undefined,
  readSignal: string | null | undefined,
) {
  if (outcome.kind === "unavailable") {
    return;
  }

  const nextUserId = outcome.state.user?.id ?? null;
  const previousUserId = queryCacheUserId;

  const previousOwner =
    queryCacheSignal === undefined ? previousSignal : queryCacheSignal;

  queryCacheUserId = nextUserId;
  queryCacheSignal = readSignal ?? null;

  const signedOutFromKnownOrUnknownUser =
    nextUserId === null && previousUserId !== null;

  const switchedAuthenticatedUser =
    previousUserId !== undefined &&
    previousUserId !== null &&
    nextUserId !== null &&
    previousUserId !== nextUserId;

  if (signedOutFromKnownOrUnknownUser || switchedAuthenticatedUser) {
    clearClientQueryCache(logger);
    clearScopedBrowserStorage({
      reloadClaims: "crossing",
      owner: previousOwner ?? null,
      liveOwner: readBrowserSessionSignal() ?? null,
      userId: previousUserId ?? null,
    });
  }
}

export async function readSessionUser(): Promise<SessionUser | null> {
  const response = await ownApiFetch("/api/auth/session", { method: "GET" });

  if (!response.ok) {
    return null;
  }

  const body = (await response.json()) as {
    user?: SessionUser | null;
  } | null;

  return body?.user ?? null;
}

async function fetchClientAuthOutcome(
  options: { includeProfile?: boolean } = {},
): Promise<SessionReadOutcome> {
  const includeProfile = options.includeProfile ?? true;

  try {
    const response = await ownApiFetch(
      includeProfile ? "/api/auth/session?profile=1" : "/api/auth/session",
      { method: "GET" },
    );

    if (response.headers?.has?.(SCOPE_REFUSED_HEADER)) {
      return { kind: "unavailable", state: createSignedOutState() };
    }

    if (response.status === 401) {
      return { kind: "signed_out", state: createSignedOutState() };
    }

    if (!response.ok) {
      return { kind: "unavailable", state: createSignedOutState() };
    }

    const body = (await response.json()) as {
      user?: SessionUser | null;
      profile?: SessionProfile | null;
    } | null;

    const user = body?.user ?? null;

    if (!user) {
      return { kind: "signed_out", state: createSignedOutState() };
    }

    return {
      kind: "authenticated",
      state: {
        user,
        profile: includeProfile ? (body?.profile ?? null) : null,
        loading: false,
      },
    };
  } catch {
    return { kind: "unavailable", state: createSignedOutState() };
  }
}

export async function loadClientAuthState(
  options: { includeProfile?: boolean } = {},
): Promise<ClientAuthState> {
  const outcome = await fetchClientAuthOutcome(options);

  return outcome.state;
}

export function subscribeToClientAuthState(
  onState: (state: ClientAuthState) => void,
  options: SubscribeToClientAuthStateOptions = {},
) {
  const includeProfile = options.includeProfile ?? true;
  const logger = options.logger ?? console;
  let active = true;
  let version = 0;
  let seenSignal = readBrowserSessionSignal();

  function load(previousSignal = seenSignal) {
    const current = ++version;
    const readSignal = seenSignal;
    void fetchClientAuthOutcome({ includeProfile })
      .then((outcome) => {
        if (!active || current !== version) {
          return;
        }

        const liveSignal = readBrowserSessionSignal();

        if (readSignal !== liveSignal) {
          seenSignal = liveSignal;
          load(readSignal);

          return;
        }

        isolateQueryCacheForOutcome(
          outcome,
          logger,
          previousSignal,
          readSignal,
        );
        onState(outcome.state);
      })
      .catch((error) => {
        logger.warn("[auth] client auth state load failed", error);
      });
  }

  function recheck() {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }

    const signal = readBrowserSessionSignal();

    if (signal === seenSignal) {
      return;
    }

    const previousSignal = seenSignal;
    seenSignal = signal;
    load(previousSignal);
  }

  load();

  if (typeof window !== "undefined") {
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", recheck);
    document.addEventListener("visibilitychange", recheck);
  }

  return () => {
    active = false;

    if (typeof window !== "undefined") {
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", recheck);
      document.removeEventListener("visibilitychange", recheck);
    }
  };
}

function defaultNotify(message: string) {
  if (typeof window !== "undefined") {
    window.alert(message);
  }
}

function defaultRedirect(href: string) {
  if (typeof window !== "undefined") {
    loadDocument(withAppBasePath(href));
  }
}

export async function signOutClientSession(
  options: SignOutClientSessionOptions = {},
): Promise<SignOutClientSessionResult> {
  runSessionEndCleanups();
  const cleanups = [...sessionCleanup].map((capture) => capture());
  const signingOutUserId = queryCacheUserId;
  const signingOutSignal = readBrowserSessionSignal() ?? null;
  const signOutOnServer = options.signOutOnServer ?? defaultSignOutOnServer;
  const logger = options.logger ?? console;

  const serverSignOut = await signOutOnServer().catch((error) => {
    logger.warn("[auth] server signout request failed", error);

    return {
      ok: false,
      message: DEFAULT_SIGN_OUT_ERROR,
    };
  });

  if (!serverSignOut.ok) {
    const message = serverSignOut.message ?? DEFAULT_SIGN_OUT_ERROR;
    (options.notify ?? defaultNotify)(message);

    return { ok: false, message, redirected: false };
  }

  const liveSignal = readBrowserSessionSignal() ?? null;

  const cleanedOwners = cleanups
    .map((cleanup) => cleanup())
    .filter((owned) => typeof owned === "boolean");

  const liveSessionReplaced =
    liveSignal !== null &&
    (signingOutSignal === null || liveSignal !== signingOutSignal);

  const switchedToDifferentKnownUser =
    signingOutUserId != null &&
    queryCacheUserId != null &&
    queryCacheUserId !== signingOutUserId;

  const sessionCookieCleared = signingOutSignal !== null && liveSignal === null;

  const foreignCleanupOwner =
    !sessionCookieCleared &&
    cleanedOwners.length > 0 &&
    !cleanedOwners.some(Boolean);

  const replacedByAnotherSession =
    liveSessionReplaced || switchedToDifferentKnownUser || foreignCleanupOwner;

  if (replacedByAnotherSession) {
    clearScopedBrowserStorage({
      reloadClaims: "crossing",
      owner: signingOutSignal,
      liveOwner: liveSignal,
      userId: signingOutUserId ?? null,
      explicitSignOut:
        !liveSessionReplaced &&
        !switchedToDifferentKnownUser &&
        liveSignal === null,
    });

    return { ok: true, redirected: false };
  }

  clearScopedBrowserStorage({
    reloadClaims: "all",
    owner: signingOutSignal,
    liveOwner: liveSignal,
    userId: signingOutUserId ?? queryCacheUserId ?? null,
    explicitSignOut: true,
  });
  queryCacheUserId = null;
  queryCacheSignal = null;
  clearClientQueryCache(logger);

  const redirectTo = options.redirectTo ?? DEFAULT_SIGN_OUT_REDIRECT;
  (options.redirect ?? defaultRedirect)(redirectTo);

  return { ok: true, redirected: true };
}
