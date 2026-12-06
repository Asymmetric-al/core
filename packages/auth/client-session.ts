"use client";

import { loadDocument, withAppBasePath } from "@asym/database/document-reload";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient } from "@asym/database/providers";

import {
  signOutOnServer as defaultSignOutOnServer,
  type ServerSignOutResult,
} from "./client-signout";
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
  for (const cleanup of [...sessionChangeCleanup]) cleanup();
}

const sessionEndCleanup = new Set<() => void>();

export function registerSessionEndCleanup(cleanup: () => void) {
  sessionEndCleanup.add(cleanup);
  return () => {
    sessionEndCleanup.delete(cleanup);
  };
}

export function runSessionEndCleanups() {
  for (const cleanup of [...sessionEndCleanup]) cleanup();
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

function isolateQueryCacheForUser(
  user: SessionUser | null,
  logger: Pick<Console, "warn">,
) {
  const nextUserId = user?.id ?? null;
  const previousUserId = queryCacheUserId;
  queryCacheUserId = nextUserId;

  const signedOutFromKnownOrUnknownUser =
    nextUserId === null && previousUserId !== null;
  const switchedAuthenticatedUser =
    previousUserId !== undefined &&
    previousUserId !== null &&
    nextUserId !== null &&
    previousUserId !== nextUserId;

  if (signedOutFromKnownOrUnknownUser || switchedAuthenticatedUser) {
    clearClientQueryCache(logger);
  }
}

export async function readSessionUser(): Promise<SessionUser | null> {
  const response = await ownApiFetch("/api/auth/session", { method: "GET" });
  if (!response.ok) return null;
  const body = (await response.json()) as {
    user?: SessionUser | null;
  } | null;
  return body?.user ?? null;
}

export async function loadClientAuthState(
  options: { includeProfile?: boolean } = {},
): Promise<ClientAuthState> {
  const includeProfile = options.includeProfile ?? true;
  try {
    const response = await ownApiFetch(
      includeProfile ? "/api/auth/session?profile=1" : "/api/auth/session",
      { method: "GET" },
    );
    if (!response.ok) return createSignedOutState();
    const body = (await response.json()) as {
      user?: SessionUser | null;
      profile?: SessionProfile | null;
    } | null;
    const user = body?.user ?? null;
    if (!user) return createSignedOutState();
    return {
      user,
      profile: includeProfile ? (body?.profile ?? null) : null,
      loading: false,
    };
  } catch {
    return createSignedOutState();
  }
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

  function load() {
    const current = ++version;
    void loadClientAuthState({ includeProfile })
      .then((state) => {
        if (!active || current !== version) return;
        isolateQueryCacheForUser(state.user, logger);
        onState(state);
      })
      .catch((error) => {
        logger.warn("[auth] client auth state load failed", error);
      });
  }

  function recheck() {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    )
      return;
    const signal = readBrowserSessionSignal();
    if (signal === seenSignal) return;
    seenSignal = signal;
    load();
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

  const cleanedOwners = cleanups
    .map((cleanup) => cleanup())
    .filter((owned) => typeof owned === "boolean");
  if (
    signingOutUserId !== queryCacheUserId ||
    (cleanedOwners.length > 0 && !cleanedOwners.some(Boolean))
  ) {
    return { ok: true, redirected: false };
  }
  if (queryCacheUserId != null && queryCacheUserId !== signingOutUserId) {
    return { ok: true, redirected: false };
  }
  queryCacheUserId = null;
  clearClientQueryCache(logger);

  const redirectTo = options.redirectTo ?? DEFAULT_SIGN_OUT_REDIRECT;
  (options.redirect ?? defaultRedirect)(redirectTo);
  return { ok: true, redirected: true };
}
