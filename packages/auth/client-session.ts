"use client";

import { loadDocument, withAppBasePath } from "@asym/database/document-reload";
import { leaveInsteadOfReloading } from "@asym/database/document-reload-claim";
import {
  continuesDocumentSession,
  readDocumentSession,
} from "@asym/database/document-scope";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient } from "@asym/database/providers";
import { SCOPE_REFUSED_HEADER } from "@asym/database/request-scope-headers";
import { signInPathAfter } from "@asym/database/session-end";
import { isSessionHeld, sessionHoldEnded } from "@asym/database/session-hold";

import { signOutOnServer as defaultSignOutOnServer } from "./client-signout";
import type { ServerSignOutResult } from "./client-signout";
import { markSharedBrowserSessionChange } from "./clipboard-reset";
import { isObjectValue, isText, isTruthValue } from "./guards";

import type { SessionProfile, SessionUser } from "./session-profile";

const DEFAULT_SIGN_OUT_ERROR = "Unable to sign out. Please try again.";
const DEFAULT_SIGN_OUT_REDIRECT = signInPathAfter("signed_out");

export interface ClientAuthState {
  user: SessionUser | null;
  profile: SessionProfile | null;
  loading: boolean;
}

export interface SubscribeToClientAuthStateOptions {
  includeProfile?: boolean;
  logger?: Pick<Console, "warn">;
  onReadFailed?: (failed: boolean) => void;
  keepStateWhenUnread?: boolean;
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

type SessionCleanupCapture = () => (() => boolean) | (() => void);

const sessionCleanup = new Set<SessionCleanupCapture>();

export function registerClientSessionCleanup(
  captureCleanup: SessionCleanupCapture,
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

  const snapshot = [...sessionChangeCleanup];

  for (const cleanup of snapshot) {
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
  const snapshot = [...sessionEndCleanup];

  for (const cleanup of snapshot) {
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
  | { kind: "unavailable"; state: ClientAuthState }
  | { kind: "failed"; refused: boolean; state: ClientAuthState };

function isolateQueryCacheForOutcome(
  outcome: SessionReadOutcome,
  logger: Pick<Console, "warn">,
  previousSignal: string | null | undefined,
  readSignal: string | null | undefined,
) {
  if (outcome.kind === "unavailable" || outcome.kind === "failed") {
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

function isNullableText(value: unknown): value is string | null {
  return value === null || isText(value);
}

function isSessionUser(value: unknown): value is SessionUser {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "email" in value &&
    isNullableText(value.email)
  );
}

function isSessionProfile(value: unknown): value is SessionProfile {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "user_id" in value &&
    isText(value.user_id) &&
    "email" in value &&
    isNullableText(value.email) &&
    "first_name" in value &&
    isNullableText(value.first_name) &&
    "last_name" in value &&
    isNullableText(value.last_name) &&
    "display_name" in value &&
    isNullableText(value.display_name) &&
    "avatar_url" in value &&
    isNullableText(value.avatar_url)
  );
}

export async function readSessionUser(): Promise<SessionUser | null> {
  const response = await ownApiFetch("/api/auth/session", { method: "GET" });

  if (!response.ok) {
    return null;
  }

  const body: unknown = await response.json();

  return isObjectValue(body) && "user" in body && isSessionUser(body.user)
    ? body.user
    : null;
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
      return {
        kind: "failed",
        refused: response.status === 403,
        state: createSignedOutState(),
      };
    }

    const body: unknown = await response.json();

    if (
      !isObjectValue(body) ||
      !("user" in body) ||
      !isSessionUser(body.user)
    ) {
      return { kind: "signed_out", state: createSignedOutState() };
    }

    const profile =
      includeProfile && "profile" in body && isSessionProfile(body.profile)
        ? body.profile
        : null;

    return {
      kind: "authenticated",
      state: { user: body.user, profile, loading: false },
    };
  } catch {
    return { kind: "failed", refused: false, state: createSignedOutState() };
  }
}

type SessionRequest = {
  order: number;
  signal: string | null | undefined;
  includeProfile: boolean;
  result: Promise<SessionReadOutcome>;
  refresh?: SessionRequest;
};

let readOrder = 0;

function requestSession(includeProfile: boolean): SessionRequest {
  return {
    order: ++readOrder,
    signal: readDocumentSession(),
    includeProfile,
    result: fetchClientAuthOutcome({ includeProfile }),
  };
}

type SessionOwner = {
  userId: string;
  profileId: string | null | undefined;
  signal: string | null | undefined;
};

type PendingRead = {
  kind: "pending";
  order: number;
  retry: boolean;
  newerOwner?: SessionOwner;
};

type SessionRead =
  | PendingRead
  | {
      kind: "failed";
      includeProfile: boolean;
      retry: (request: SessionRequest) => Promise<void>;
    }
  | { kind: "authenticated"; owner: SessionOwner };

const sessionReads = new Map<() => void, SessionRead>();

function sameSession(a: SessionOwner, b: SessionOwner) {
  return (
    a.signal === b.signal ||
    (continuesDocumentSession(a.signal) && continuesDocumentSession(b.signal))
  );
}

function differentOwner(a: SessionOwner, b: SessionOwner | undefined) {
  return (
    !b ||
    !sameSession(a, b) ||
    a.userId !== b.userId ||
    (a.profileId !== undefined &&
      b.profileId !== undefined &&
      a.profileId !== b.profileId)
  );
}

function reconcileSessionReads(
  current: PendingRead,
  failed: boolean,
  owner: SessionOwner | undefined,
) {
  for (const [retire, read] of sessionReads) {
    if (
      read.kind === "pending" &&
      read.order < current.order &&
      (current.retry || read.retry) &&
      !failed
    ) {
      if (!owner) {
        retire();
      } else if (
        owner.profileId !== undefined ||
        differentOwner(owner, read.newerOwner)
      ) {
        read.newerOwner = owner;
      }
    }

    if (
      current.retry &&
      read.kind === "authenticated" &&
      (!continuesDocumentSession(read.owner.signal) ||
        (!failed && differentOwner(read.owner, owner)))
    ) {
      retire();
    }
  }
}

export async function retryClientAuthState() {
  const failed = [...sessionReads.values()].filter(
    (read) => read.kind === "failed",
  );

  if (failed.length === 0) {
    return;
  }

  const request = requestSession(failed.some((read) => read.includeProfile));
  await Promise.all(failed.map((read) => read.retry(request)));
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
  let seenSignal = readDocumentSession();

  function reportLoadFailure(cause: unknown) {
    logger.warn("[auth] client auth state load failed", cause);
  }

  function retire() {
    sessionReads.delete(retire);
    options.onReadFailed?.(false);
    onState(createSignedOutState());
  }

  async function load(
    previousSignal = seenSignal,
    retry = false,
    request = requestSession(includeProfile),
  ): Promise<void> {
    const current: PendingRead = {
      kind: "pending",
      order: request.order,
      retry,
    };

    sessionReads.set(retire, current);
    seenSignal = request.signal;
    const outcome = await request.result;

    if (sessionReads.get(retire) !== current) {
      return;
    }

    if (isSessionHeld()) {
      await sessionHoldEnded();

      if (sessionReads.get(retire) === current) {
        await load(previousSignal, retry);
      }

      return;
    }

    if (request.signal !== readBrowserSessionSignal()) {
      request.refresh ??= requestSession(request.includeProfile);
      await load(request.signal, retry, request.refresh);

      return;
    }

    const failed = outcome.kind === "failed";

    const owner = outcome.state.user
      ? {
          signal: request.signal,
          userId: outcome.state.user.id,
          profileId: request.includeProfile
            ? (outcome.state.profile?.id ?? null)
            : undefined,
        }
      : undefined;

    if (
      !failed &&
      current.newerOwner &&
      differentOwner(current.newerOwner, owner)
    ) {
      retire();

      return;
    }

    isolateQueryCacheForOutcome(
      outcome,
      logger,
      previousSignal,
      request.signal,
    );
    reconcileSessionReads(current, failed, owner);

    if (failed) {
      sessionReads.set(retire, {
        kind: "failed",
        includeProfile,
        retry: (next) => load(seenSignal, true, next).catch(reportLoadFailure),
      });
    } else if (owner) {
      sessionReads.set(retire, {
        kind: "authenticated",
        owner: includeProfile ? owner : { ...owner, profileId: undefined },
      });
    } else {
      sessionReads.delete(retire);
    }

    options.onReadFailed?.(failed);

    if (
      outcome.kind === "failed" &&
      !outcome.refused &&
      options.keepStateWhenUnread
    ) {
      return;
    }

    onState(
      includeProfile ? outcome.state : { ...outcome.state, profile: null },
    );
  }

  function recheck() {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }

    const failedInEarlierSession =
      sessionReads.get(retire)?.kind === "failed" &&
      seenSignal !== readBrowserSessionSignal();

    if (continuesDocumentSession(seenSignal) && !failedInEarlierSession) {
      return;
    }

    load().catch(reportLoadFailure);
  }

  load().catch(reportLoadFailure);

  if (typeof window !== "undefined") {
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", recheck);
    document.addEventListener("visibilitychange", recheck);
  }

  return () => {
    sessionReads.delete(retire);

    if (typeof window !== "undefined") {
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", recheck);
      document.removeEventListener("visibilitychange", recheck);
    }
  };
}

function defaultNotify(message: string) {
  if (typeof window !== "undefined") {
    // oxlint-disable-next-line eslint/no-alert -- AL-2728: callers without a notification handler must see a failed sign-out before proceeding.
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

  const leaving =
    options.redirectTo === undefined || options.redirect
      ? null
      : leaveInsteadOfReloading(withAppBasePath(options.redirectTo));

  function serverSignOutFailed(cause: unknown): ServerSignOutResult {
    logger.warn("[auth] server signout request failed", cause);

    return {
      ok: false,
      message: DEFAULT_SIGN_OUT_ERROR,
    };
  }

  const serverSignOut = await signOutOnServer().catch(serverSignOutFailed);

  if (!serverSignOut.ok) {
    leaving?.stay();
    const message = serverSignOut.message ?? DEFAULT_SIGN_OUT_ERROR;
    (options.notify ?? defaultNotify)(message);

    return { ok: false, message, redirected: false };
  }

  const liveSignal = readBrowserSessionSignal() ?? null;

  const cleanedOwners: boolean[] = [];

  for (const cleanup of cleanups) {
    const owned = cleanup();

    if (isTruthValue(owned)) {
      cleanedOwners.push(owned);
    }
  }

  const liveSessionReplaced =
    liveSignal !== null &&
    (signingOutSignal === null || liveSignal !== signingOutSignal);

  const switchedToDifferentKnownUser =
    isText(signingOutUserId) &&
    isText(queryCacheUserId) &&
    queryCacheUserId !== signingOutUserId;

  const sessionCookieCleared = signingOutSignal !== null && liveSignal === null;

  const foreignCleanupOwner =
    !sessionCookieCleared &&
    cleanedOwners.length > 0 &&
    !cleanedOwners.some(Boolean);

  const replacedByAnotherSession =
    liveSessionReplaced || switchedToDifferentKnownUser || foreignCleanupOwner;

  if (replacedByAnotherSession) {
    leaving?.stay();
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

  if (leaving) {
    leaving.go();
  } else {
    (options.redirect ?? defaultRedirect)(
      options.redirectTo ?? DEFAULT_SIGN_OUT_REDIRECT,
    );
  }

  return { ok: true, redirected: true };
}
