import { appPathname, withAppBasePath } from "@asym/database/app-base-path";

import type { init, replayIntegration } from "@sentry/nextjs";

type SentryOptions = Parameters<typeof init>[0];

type ReplayIntegrationOptions = NonNullable<
  Parameters<typeof replayIntegration>[0]
>;

export const ERROR_TUNNEL_PATH = "/api/monitoring";

const TUNNEL_TRANSACTION =
  /^[A-Z]+ (?:\/(?:admin|missionary))?\/api\/monitoring$/;

const PROXY_TRANSACTION = /^middleware [A-Z]+$/;
const TUNNEL_PATHNAME = /^(?:\/(?:admin|missionary))?\/api\/monitoring$/;

const SIGN_IN_SCREEN =
  /^\/(?:login|register|forgot-password(?:\/reset)?|invite\/[^/]+|auth\/.+|operator(?:\/.*)?)$/;

const OPERATOR_AREA = /^\/operator(?:\/.*)?$/;
const INVITE_PATH_PATTERN = /^\/(?:invite|auth\/link)\/[^/?#]+\/?$/;

const INVITE_URL_FRAGMENT_PATTERN =
  /(\/(?:invite|auth\/link)\/[^/?#\s"'<>]+\/?(?:\?[^#\s"'<>]*)?)#[^\s"'<>]*/g;

let pendingInviteFragment: { pathname: string; verifier: string } | null = null;

function normalizedAppPathname(pathname: string): string {
  const stripped = appPathname(pathname);

  return stripped.length > 1 && stripped.endsWith("/")
    ? stripped.slice(0, -1)
    : stripped;
}

const CLIENT_SECRET_PARAM_PATTERN =
  /([?&](?:payment_intent_client_secret|setup_intent_client_secret|client_secret)=)[^&#\s"'<>]*/g;

const CLIENT_SECRET_VALUE_PATTERN =
  /\b(?:pi|seti)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+/g;

export function errorTunnelAddress(): string {
  return withAppBasePath(ERROR_TUNNEL_PATH);
}

function decodedPathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname.replaceAll(/%([0-7][0-9A-Fa-f])/g, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  }
}

function matchesAsServedOrDecoded(pattern: RegExp, pathname: string): boolean {
  return [pathname, decodedPathname(pathname)].some((form) =>
    pattern.test(normalizedAppPathname(form)),
  );
}

export function isSignInScreen(pathname: string): boolean {
  return matchesAsServedOrDecoded(SIGN_IN_SCREEN, pathname);
}

function isOperatorArea(pathname: string): boolean {
  return matchesAsServedOrDecoded(OPERATOR_AREA, pathname);
}

export function scrubInviteFragmentFromUrl(value: string): string {
  return value.replaceAll(INVITE_URL_FRAGMENT_PATTERN, "$1");
}

export function scrubClientSecrets(value: string): string {
  return value
    .replaceAll(CLIENT_SECRET_PARAM_PATTERN, "$1[Filtered]")
    .replaceAll(CLIENT_SECRET_VALUE_PATTERN, "[Filtered]");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

export function scrubInviteFragmentsDeep<T>(
  value: T,
  depth = 0,
  seen = new WeakSet<object>(),
): T {
  if (depth > 16 || value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return scrubClientSecrets(scrubInviteFragmentFromUrl(value)) as T;
  }

  if (typeof value !== "object") {
    return value;
  }

  if (seen.has(value)) {
    return value;
  }

  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = scrubInviteFragmentsDeep(value[i], depth + 1, seen);
    }

    return value;
  }

  if (isPlainRecord(value)) {
    const record: Record<string, unknown> = value;

    for (const key of Object.keys(record)) {
      record[key] = scrubInviteFragmentsDeep(record[key], depth + 1, seen);
    }
  }

  return value;
}

type BrowserWindowLike = {
  location: {
    origin: string;
    pathname: string;
    search: string;
    hash: string;
  };
  history: {
    state: unknown;
    replaceState: (data: unknown, unused: string, url?: string | null) => void;
  };
};

function getBrowserWindow(): BrowserWindowLike | undefined {
  return (globalThis as { window?: BrowserWindowLike }).window;
}

export function clearPendingInviteFragment(nextHref?: string): void {
  if (!pendingInviteFragment) {
    return;
  }

  if (!nextHref) {
    pendingInviteFragment = null;

    return;
  }

  try {
    const win = getBrowserWindow();
    const base = win ? win.location.origin : "https://invalid.local";

    const nextPathname = normalizedAppPathname(
      new URL(nextHref, base).pathname,
    );

    if (nextPathname !== pendingInviteFragment.pathname) {
      pendingInviteFragment = null;
    }
  } catch {
    pendingInviteFragment = null;
  }
}

export function captureAndStripInviteFragment(): string | null {
  const win = getBrowserWindow();

  if (!win) {
    return null;
  }

  const { pathname, search, hash } = win.location;
  const normalizedPathname = normalizedAppPathname(pathname);

  if (!INVITE_PATH_PATTERN.test(normalizedPathname) || !hash) {
    if (
      pendingInviteFragment &&
      pendingInviteFragment.pathname !== normalizedPathname
    ) {
      pendingInviteFragment = null;
    }

    return null;
  }

  const verifier = hash.startsWith("#") ? hash.slice(1).trim() : hash.trim();
  win.history.replaceState(win.history.state, "", `${pathname}${search}`);

  if (verifier) {
    pendingInviteFragment = { pathname: normalizedPathname, verifier };

    return verifier;
  }

  pendingInviteFragment = null;

  return null;
}

export function consumeInviteFragment(pathname: string): string | null {
  if (!pendingInviteFragment) {
    return null;
  }

  const current = pendingInviteFragment;
  pendingInviteFragment = null;

  if (current.pathname !== normalizedAppPathname(pathname)) {
    return null;
  }

  return current.verifier;
}

const SIGN_IN_DOM_BLOCK_SELECTORS = [
  "[data-slot='auth-shell']",
  "[data-slot='sign-in-backdrop']",
  "[data-slot='operator-area']",
] as const;

export function getInviteSafeReplayOptions(): ReplayIntegrationOptions {
  return {
    block: [...SIGN_IN_DOM_BLOCK_SELECTORS],
    beforeAddRecordingEvent(event) {
      const win = (
        globalThis as { window?: { location?: { pathname?: string } } }
      ).window;

      if (win?.location?.pathname && isSignInScreen(win.location.pathname)) {
        return null;
      }

      return scrubInviteFragmentsDeep(event);
    },
  };
}

type ReplayLifecycle = {
  getRecordingMode(): "session" | "buffer" | undefined;
  start(): void;
  startBuffering(): void;
  stop(options?: { flush?: boolean }): Promise<void>;
};

type HistoryWrite = (
  data: unknown,
  unused: string,
  url?: string | URL | null,
) => void;

type ReplayWindowLike = {
  location: { href: string; pathname: string };
  history: { pushState: HistoryWrite; replaceState: HistoryWrite };
  setTimeout: (callback: () => void, delay: number) => number;
};

type ReplayContainerLike = {
  isEnabled?: () => boolean;
  startRecording?: () => void;
  stopRecording?: () => boolean;
};

const guardedReplayContainers = new WeakSet<ReplayContainerLike>();

export function replayOffSignInScreens<Replay extends ReplayLifecycle>(
  replay: Replay,
  options: {
    install: (replay: Replay) => void;
    sessionSampleRate: number;
    random?: () => number;
  },
): (href: string) => void {
  const win = (globalThis as { window?: ReplayWindowLike }).window;

  if (!win) {
    return () => undefined;
  }

  const { install, sessionSampleRate, random = Math.random } = options;
  let installed = false;
  let halting = false;
  let stopping: Promise<PromiseSettledResult<void>[]> | null = null;
  let checkQueued = false;
  let operatorAreaShown = false;

  const replayOff = (pathname: string): boolean => {
    if (isOperatorArea(pathname)) {
      operatorAreaShown = true;
    }

    return operatorAreaShown || isSignInScreen(pathname);
  };

  const getContainer = (): ReplayContainerLike | undefined =>
    (replay as { _replay?: ReplayContainerLike })._replay;

  const guardContainer = () => {
    const container = getContainer();

    if (!container || guardedReplayContainers.has(container)) {
      return;
    }

    guardedReplayContainers.add(container);
    const originalStartRecording = container.startRecording;

    if (typeof originalStartRecording === "function") {
      container.startRecording = function (this: ReplayContainerLike) {
        if (
          halting ||
          isSignInScreen(win.location.pathname) ||
          (typeof this.isEnabled === "function" && !this.isEnabled())
        ) {
          this.stopRecording?.();

          return;
        }

        return originalStartRecording.call(this);
      };
    }
  };

  const halt = () => {
    halting = true;
    guardContainer();

    if (!installed) {
      return;
    }

    if (replay.getRecordingMode() === undefined) {
      getContainer()?.stopRecording?.();

      return;
    }

    const stopped = Promise.allSettled([replay.stop({ flush: false })]);
    stopping = stopped;
    void stopped.then(() => {
      if (stopping === stopped) {
        stopping = null;
      }

      if (halting || isSignInScreen(win.location.pathname)) {
        getContainer()?.stopRecording?.();

        if (replay.getRecordingMode() !== undefined) {
          halt();
        }
      }
    });
  };

  const resume = (): void => {
    if (replayOff(win.location.pathname)) {
      return halt();
    }

    if (stopping) {
      void stopping.then(resume);

      return;
    }

    halting = false;

    if (!installed) {
      installed = true;
      install(replay);
      guardContainer();

      return;
    }

    guardContainer();

    if (replay.getRecordingMode() !== undefined) {
      return;
    }

    if (random() < sessionSampleRate) {
      replay.start();
    } else {
      replay.startBuffering();
    }
  };

  const committed = () => {
    if (replayOff(win.location.pathname)) {
      return halt();
    }

    if (checkQueued) {
      return;
    }

    checkQueued = true;
    win.setTimeout(() => {
      checkQueued = false;
      resume();
    }, 0);
  };

  for (const method of ["pushState", "replaceState"] as const) {
    const write = win.history[method];
    win.history[method] = function (
      this: unknown,
      ...args: Parameters<HistoryWrite>
    ) {
      write.apply(this, args);
      committed();
    };
  }

  const leadsToReplayOff = (href: string): boolean => {
    try {
      return replayOff(new URL(href, win.location.href).pathname);
    } catch {
      return true;
    }
  };

  resume();

  return (href) => {
    if (leadsToReplayOff(href)) {
      halt();
    }
  };
}

/** Preserve v10 collection and trace behavior while the SDK runs on v11. */
export function getSentryCompatibilityOptions() {
  const sensitiveKeys = [
    "forwarded",
    "-ip",
    "remote-",
    "via",
    "-user",
    "x-asym-front-",
  ];

  return {
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: {
        // Node RequestData does not filter query values inside Referer.
        // Deny the whole header consistently across runtimes.
        request: { deny: [...sensitiveKeys, "referer", "referrer"] },
        response: { deny: [...sensitiveKeys] },
      },
      httpBodies: [],
      urlQueryParams: {
        deny: [
          ...sensitiveKeys,
          "payment_intent_client_secret",
          "setup_intent_client_secret",
          "client_secret",
        ],
      },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      graphQL: { document: false, variables: false },
      frameContextLines: 7,
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubInviteFragmentsDeep(breadcrumb);
    },
    beforeSend(event) {
      return scrubInviteFragmentsDeep(event);
    },
    // oxlint-disable-next-line typescript/no-deprecated -- with traceLifecycle static this callback still runs, and beforeSendSpan cannot drop a transaction or scrub its request, breadcrumbs and tags (AL-2728)
    beforeSendTransaction(event) {
      const name = event.transaction ?? "";
      const target = event.contexts?.trace?.data?.["http.target"];

      if (
        TUNNEL_TRANSACTION.test(name) ||
        (PROXY_TRANSACTION.test(name) &&
          typeof target === "string" &&
          TUNNEL_PATHNAME.test(target))
      ) {
        return null;
      }

      return scrubInviteFragmentsDeep(event);
    },
    // Scope tags still apply to transactions in this supported compatibility mode.
    traceLifecycle: "static" as const,
    attachStacktrace: false,
    // No profiling integration was installed in v10. Keep profiling disabled.
    profileSessionSampleRate: 0,
    profileLifecycle: "trace" as const,
  } satisfies SentryOptions;
}
