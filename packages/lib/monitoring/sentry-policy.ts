import {
  parseSubRoleAddress,
  parseTenantAddress,
} from "@asym/auth/tenant-address";
import { appPathname, withAppBasePath } from "@asym/database/app-base-path";
import { withStaticSpan } from "@sentry/nextjs";

import { isLockedRoomKey } from "../locked-room";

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
const CONFIDENTIAL_AREA = /^\/(?:care|check-in)(?:\/.*)?$/;

function plainOrPercentEncoded(address: string): string {
  return Array.from(address, (character) => {
    const code = character.codePointAt(0)?.toString(16) ?? "";

    return `(?:${character}|%(?:25)*${code})`;
  }).join("");
}

const CARE_RECORD_ADDRESSES = [
  "care/directory/",
  "care/cases/",
  "care/intakes/",
  "member-care/case-files/",
  "member-care/intakes/",
  "intake_id=",
  "member-care/sealed-cases/",
  "member-care/emergency-access/",
  "member-care/emergency-access/reviews/",
];

const CARE_RECORD_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

const CARE_RECORD_ADDRESS_PATTERN = new RegExp(
  `(${CARE_RECORD_ADDRESSES.map(plainOrPercentEncoded).join("|")})${CARE_RECORD_ID}`,
  "gi",
);

const CASE_PAGE_ID = String.raw`(?:${CARE_RECORD_ID}|(?:\[|%(?:25)*5b)(?:Filtered|id)(?:\]|%(?:25)*5d))`;

const CASE_PAGE_PATH = `${plainOrPercentEncoded("member-care/sealed-cases/")}${CASE_PAGE_ID}(?:${plainOrPercentEncoded("/files")}|${plainOrPercentEncoded("/log")})(?:/|%(?:25)*2f)?`;

const CASE_PAGE_QUERY = new RegExp(CASE_PAGE_PATH, "i");

const CASE_PAGE_PATTERN = new RegExp(
  `(${CASE_PAGE_PATH})(?:\\?|%(?:25)*3f)[^#\\s"'<>]*`,
  "gi",
);

const SIGNED_UPLOAD_PATH = plainOrPercentEncoded(
  "storage/v1/object/upload/sign/",
);

const SIGNED_UPLOAD_QUERY = new RegExp(SIGNED_UPLOAD_PATH, "i");

const SIGNED_UPLOAD_PATTERN = new RegExp(
  `(${SIGNED_UPLOAD_PATH})[^\\s"'<>]*`,
  "gi",
);

const ACCOUNTING_RETURN = `((?:${[
  "accounting/connection/quickbooks/callback",
  "accounting/connection/xero/callback",
]
  .map(plainOrPercentEncoded)
  .join("|")})/?)`;

const ACCOUNTING_QUERY_PATTERN = new RegExp(
  `${ACCOUNTING_RETURN}|${plainOrPercentEncoded("api.xero.com/connections")}`,
  "i",
);

const ACCOUNTING_ADDRESS_PATTERN = new RegExp(
  `(?:${ACCOUNTING_RETURN}|(${[
    "appcenter.intuit.com/connect/oauth2",
    "login.xero.com/identity/connect/authorize",
    "api.xero.com/connections",
  ]
    .map(plainOrPercentEncoded)
    .join("|")}))(?:\\?|%(?:25)*3f)[^#\\s"'<>]*`,
  "gi",
);

const QUICKBOOKS_COMPANY_PATTERN = new RegExp(
  `((?:${plainOrPercentEncoded("v3/company/")}|${plainOrPercentEncoded(
    "companyinfo/",
  )}))(?:[0-9]|%(?:25)*3[0-9])+`,
  "gi",
);

const QUERY_KEYS: ReadonlySet<string> = new Set([
  "query_string",
  "http.query",
  "url.query",
]);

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
      String.fromCodePoint(Number.parseInt(hex, 16)),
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

function isConfidentialArea(pathname: string): boolean {
  return [pathname, decodedPathname(pathname)].some((form) => {
    const served = normalizedAppPathname(form);
    const address = parseTenantAddress(served) ?? parseSubRoleAddress(served);

    return CONFIDENTIAL_AREA.test(address?.innerPathname ?? served);
  });
}

function isUnrecordedScreen(pathname: string): boolean {
  return isSignInScreen(pathname) || isConfidentialArea(pathname);
}

export function scrubInviteFragmentFromUrl(value: string): string {
  return value.replaceAll(INVITE_URL_FRAGMENT_PATTERN, "$1");
}

export function scrubClientSecrets(value: string): string {
  return value
    .replaceAll(CLIENT_SECRET_PARAM_PATTERN, "$1[Filtered]")
    .replaceAll(CLIENT_SECRET_VALUE_PATTERN, "[Filtered]");
}

function scrubCareRecordFromUrl(value: string): string {
  return value
    .replaceAll(CASE_PAGE_PATTERN, "$1")
    .replaceAll(CARE_RECORD_ADDRESS_PATTERN, "$1[Filtered]");
}

function scrubSignedUploads(value: string): string {
  return value.replaceAll(SIGNED_UPLOAD_PATTERN, "$1[Filtered]");
}

function scrubAccountingAddresses(value: string): string {
  return value
    .replaceAll(ACCOUNTING_ADDRESS_PATTERN, "$1$2")
    .replaceAll(QUICKBOOKS_COMPANY_PATTERN, "$1[Filtered]");
}

function scrubText(value: string): string {
  return scrubAccountingAddresses(
    scrubSignedUploads(
      scrubCareRecordFromUrl(
        scrubClientSecrets(scrubInviteFragmentFromUrl(value)),
      ),
    ),
  );
}

function isStringValue(value: unknown): value is string {
  return typeof value === "string";
}

function isNonNullObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

const PRIVATE_QUERY_KEYS: ReadonlySet<string> = new Set([
  ...QUERY_KEYS,
  "url.search",
  "search",
  "query",
]);

function scrubQueryFields({
  node,
  keys,
}: {
  node: object;
  keys: ReadonlySet<string>;
}): void {
  for (const key of Object.keys(node)) {
    const descriptor = Object.getOwnPropertyDescriptor(node, key);

    if (keys.has(key) && descriptor?.writable === true) {
      Object.defineProperty(node, key, { ...descriptor, value: "[Filtered]" });
    }
  }
}

function filterLockedRoomKey({
  node,
  key,
  descriptor: { configurable, enumerable },
}: {
  node: object;
  key: string;
  descriptor: PropertyDescriptor;
}): void {
  Reflect.defineProperty(
    node,
    key,
    configurable
      ? { value: "[Filtered]", enumerable, configurable, writable: true }
      : { value: "[Filtered]" },
  );
}

const FILTERED = "[Filtered]";
const MAX_REDACTED_OBJECTS = 50_000;
const ERROR_TEXT = ["name", "message", "stack"] as const;

interface TelemetryNode {
  readonly [key: string]: TelemetryValue;
}

type TelemetryValue =
  | TelemetryNode
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined;

type TelemetryCopy = TelemetryValue | object;

type Redact = (value: TelemetryValue) => TelemetryCopy;

interface TelemetrySerializer {
  toJSON: (key: string) => TelemetryValue;
}

function isTelemetryNode<T>(value: T): value is T & TelemetryNode {
  return typeof value === "object" && value !== null;
}

function holdsProperties(value: TelemetryValue): value is TelemetryNode {
  return typeof value === "object" && value !== null;
}

function isTelemetryMap(
  value: TelemetryNode,
): value is TelemetryNode & ReadonlyMap<TelemetryValue, TelemetryValue> {
  return value instanceof Map;
}

function isTelemetrySet(
  value: TelemetryNode,
): value is TelemetryNode & ReadonlySet<TelemetryValue> {
  return value instanceof Set;
}

function isFunctionValue(value: unknown): value is () => void {
  return typeof value === "function";
}

function isSerializer(
  value: TelemetryNode,
): value is TelemetryNode & TelemetrySerializer {
  return typeof value.toJSON === "function";
}

function isBinary(
  value: TelemetryNode,
): value is TelemetryNode & (ArrayBufferLike | ArrayBufferView) {
  return (
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" &&
      value instanceof SharedArrayBuffer)
  );
}

function isPlatformObject(
  value: TelemetryNode,
): value is TelemetryNode & EventTarget {
  return typeof EventTarget !== "undefined" && value instanceof EventTarget;
}

function readOrFilter<Value>(read: () => Value): Value | typeof FILTERED {
  try {
    return read();
  } catch {
    return FILTERED;
  }
}

function propertyKeys(source: TelemetryNode): ReadonlySet<string> {
  const keys = new Set(Object.getOwnPropertyNames(source));

  for (const key in source) {
    if (!keys.has(key)) {
      keys.add(key);
    }
  }

  return keys;
}

function copyProperties({
  source,
  copy,
  redact,
}: {
  source: TelemetryNode;
  copy: object;
  redact: Redact;
}): void {
  for (const key of propertyKeys(source)) {
    if (key === "length" && Array.isArray(source)) {
      continue;
    }

    const own = Object.getOwnPropertyDescriptor(source, key);

    const value = isLockedRoomKey(key)
      ? FILTERED
      : readOrFilter(() => source[key]);

    if (isFunctionValue(value) && (key === "toJSON" || !own)) {
      continue;
    }

    Object.defineProperty(copy, key, {
      value: redact(value),
      enumerable: own?.enumerable ?? true,
      configurable: true,
      writable: true,
    });
  }
}

function copyErrorText(source: Error, copy: Error): void {
  for (const key of ERROR_TEXT) {
    Object.defineProperty(copy, key, {
      value: readOrFilter(() => source[key]),
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
}

export function redactLockedRoomTelemetry<T>(value: T): T {
  const copies = new Map<TelemetryNode, TelemetryCopy>();
  const pending: (() => void)[] = [];

  const copyStructure = (source: TelemetryNode): TelemetryCopy => {
    if (isTelemetryMap(source)) {
      const copy = new Map<TelemetryCopy, TelemetryCopy>();

      pending.push(() => {
        for (const [key, item] of source) {
          copy.set(
            redact(key),
            isStringValue(key) && isLockedRoomKey(key)
              ? FILTERED
              : redact(item),
          );
        }
      });

      return copy;
    }

    if (isTelemetrySet(source)) {
      const copy = new Set<TelemetryCopy>();

      pending.push(() => {
        for (const item of source) {
          copy.add(redact(item));
        }
      });

      return copy;
    }

    if (source instanceof Error) {
      const copy = new Error(FILTERED);

      pending.push(() => {
        copyProperties({ source, copy, redact });
        copyErrorText(source, copy);
      });

      return copy;
    }

    const list: TelemetryCopy[] = [];

    if (Array.isArray(source)) {
      list.length = source.length;
    }

    const copy = Array.isArray(source) ? list : {};

    pending.push(() => {
      copyProperties({ source, copy, redact });
    });

    return copy;
  };

  const copyNode = (
    source: TelemetryNode,
    callsToJSON: boolean,
  ): TelemetryCopy => {
    if (isBinary(source)) {
      return source;
    }

    if (source instanceof Date) {
      return new Date(source);
    }

    if (source instanceof RegExp) {
      return new RegExp(source.source, source.flags);
    }

    if (isPlatformObject(source)) {
      return Object.prototype.toString.call(source);
    }

    if (!callsToJSON || source instanceof Error || !isSerializer(source)) {
      return copyStructure(source);
    }

    const output = source.toJSON("");

    return holdsProperties(output) ? copyNode(output, false) : output;
  };

  const redact: Redact = (item) => {
    if (!holdsProperties(item)) {
      return item;
    }

    if (!copies.has(item)) {
      copies.set(
        item,
        copies.size < MAX_REDACTED_OBJECTS
          ? readOrFilter(() => copyNode(item, true))
          : FILTERED,
      );
    }

    return copies.get(item);
  };

  const safe = { value };

  if (isTelemetryNode(value)) {
    Object.defineProperty(safe, "value", { value: redact(value) });
  }

  for (let next = pending.pop(); next; next = pending.pop()) {
    readOrFilter(next);
  }

  return safe.value;
}

export function scrubInviteFragmentsDeep<T extends object>(
  value: T,
  depth = 0,
  seen = new WeakSet(),
): T {
  const stack: { node: object; depth: number }[] = [{ node: value, depth }];
  const queries = new Set<object>();
  let privateQuery = false;

  const scrubValue = (text: string) => {
    privateQuery ||=
      SIGNED_UPLOAD_QUERY.test(text) || CASE_PAGE_QUERY.test(text);

    return scrubText(text);
  };

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current || current.depth > 16 || seen.has(current.node)) {
      continue;
    }

    seen.add(current.node);

    if (isUnknownArray(current.node)) {
      for (let i = 0; i < current.node.length; i += 1) {
        const item: unknown = current.node[i];

        if (isStringValue(item)) {
          current.node[i] = scrubValue(item);
        } else if (isNonNullObject(item)) {
          stack.push({ node: item, depth: current.depth + 1 });
        }
      }
    } else if (isPlainObject(current.node)) {
      if (
        Object.keys(current.node).some((key) => PRIVATE_QUERY_KEYS.has(key))
      ) {
        queries.add(current.node);
      }

      for (const key of Object.keys(current.node)) {
        const descriptor = Object.getOwnPropertyDescriptor(current.node, key);

        if (descriptor && isLockedRoomKey(key)) {
          filterLockedRoomKey({ node: current.node, key, descriptor });
          continue;
        }

        if (!descriptor || !("value" in descriptor)) {
          continue;
        }

        const item: unknown = descriptor.value;

        if (isStringValue(item)) {
          const scrubbed = scrubValue(item);

          if (descriptor.writable === true) {
            Object.defineProperty(current.node, key, {
              ...descriptor,
              value: scrubbed,
            });
          }
        } else if (isNonNullObject(item)) {
          stack.push({ node: item, depth: current.depth + 1 });
        }
      }
    }
  }

  for (const node of queries) {
    const values: unknown[] = Object.values(node);

    if (
      privateQuery ||
      values.some(
        (item) => isStringValue(item) && ACCOUNTING_QUERY_PATTERN.test(item),
      )
    ) {
      scrubQueryFields({
        node,
        keys: privateQuery ? PRIVATE_QUERY_KEYS : QUERY_KEYS,
      });
    }
  }

  return value;
}

type HistoryStateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly HistoryStateValue[]
  | { readonly [key: string]: HistoryStateValue };

type BrowserWindowLike = {
  location: {
    origin: string;
    pathname: string;
    search: string;
    hash: string;
  };
  history: {
    state: HistoryStateValue;
    replaceState: (
      data: HistoryStateValue,
      unused: string,
      url?: string | null,
    ) => void;
  };
};

function getBrowserWindow():
  | (BrowserWindowLike & ReplayWindowLike)
  | undefined {
  const browser: typeof globalThis & {
    window?: BrowserWindowLike & ReplayWindowLike;
  } = globalThis;

  return browser.window;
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
      const win = getBrowserWindow();

      if (
        win?.location?.pathname &&
        isUnrecordedScreen(win.location.pathname)
      ) {
        return null;
      }

      return scrubInviteFragmentsDeep(event);
    },
  };
}

type ReplayContainerLike = {
  isEnabled?: () => boolean;
  startRecording?: () => void;
  stopRecording?: () => boolean;
};

type ReplayLifecycle = {
  getRecordingMode: () => "session" | "buffer" | undefined;
  start: () => void;
  startBuffering: () => void;
  stop: (options?: { flush?: boolean }) => Promise<void>;
};

type HistoryWrite = (
  data: HistoryStateValue,
  unused: string,
  url?: string | URL | null,
) => void;

type ReplayWindowLike = {
  location: { href: string; pathname: string };
  history: { pushState: HistoryWrite; replaceState: HistoryWrite };
  setTimeout: (callback: () => void, delay: number) => number;
};

function isReplayContainerLike(value: unknown): value is ReplayContainerLike {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  return (
    "startRecording" in value ||
    "stopRecording" in value ||
    "isEnabled" in value
  );
}

function isStartRecordingMethod(
  value: ReplayContainerLike["startRecording"],
): value is () => void {
  return typeof value === "function";
}

function isEnabledMethod(
  value: ReplayContainerLike["isEnabled"],
): value is () => boolean {
  return typeof value === "function";
}

const guardedReplayContainers = new WeakSet<ReplayContainerLike>();

export function replayOffSignInScreens<Replay extends ReplayLifecycle>(
  replay: Replay,
  options: {
    install: (replay: Replay) => void;
    sessionSampleRate: number;
    random?: () => number;
  },
): (href: string) => void {
  const win: ReplayWindowLike | undefined = getBrowserWindow();

  if (win === undefined || win === null) {
    return () => undefined;
  }

  const { install, sessionSampleRate, random = Math.random } = options;
  let installed = false;
  let halting = false;
  let stopping: Promise<PromiseSettledResult<void>[]> | null = null;
  let checkQueued = false;
  let unrecordedAreaShown = false;

  const replayOff = (pathname: string): boolean => {
    if (isOperatorArea(pathname) || isConfidentialArea(pathname)) {
      unrecordedAreaShown = true;
    }

    return unrecordedAreaShown || isSignInScreen(pathname);
  };

  const getContainer = (): ReplayContainerLike | undefined => {
    const descriptor = Object.getOwnPropertyDescriptor(replay, "_replay");
    const candidate: unknown = descriptor?.value;

    return isReplayContainerLike(candidate) ? candidate : undefined;
  };

  const guardContainer = () => {
    const container = getContainer();

    if (!container || guardedReplayContainers.has(container)) {
      return;
    }

    guardedReplayContainers.add(container);
    const originalStartRecording = container.startRecording;

    if (isStartRecordingMethod(originalStartRecording)) {
      container.startRecording = function startRecording(
        this: ReplayContainerLike,
      ) {
        if (
          halting ||
          isUnrecordedScreen(win.location.pathname) ||
          (isEnabledMethod(this.isEnabled) && !this.isEnabled())
        ) {
          this.stopRecording?.();

          return;
        }

        originalStartRecording.call(this);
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
    stopped
      .then(() => {
        if (stopping === stopped) {
          stopping = null;
        }

        if (halting || isUnrecordedScreen(win.location.pathname)) {
          getContainer()?.stopRecording?.();

          if (replay.getRecordingMode() !== undefined) {
            halt();
          }
        }

        return null;
      })
      .catch(() => undefined);
  };

  const resume = (): void => {
    if (replayOff(win.location.pathname)) {
      halt();

      return;
    }

    if (stopping) {
      stopping
        .then(() => {
          resume();

          return null;
        })
        .catch(() => undefined);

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
      halt();

      return;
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
    win.history[method] = function trackedHistoryWrite(
      this: ReplayWindowLike["history"],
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
    "x-import-",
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
          "token",
          "payment_intent_client_secret",
          "setup_intent_client_secret",
          "client_secret",
          "missionary_id",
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
      const target: unknown = event.contexts?.trace?.data?.["http.target"];

      if (
        TUNNEL_TRANSACTION.test(name) ||
        (PROXY_TRANSACTION.test(name) &&
          isStringValue(target) &&
          TUNNEL_PATHNAME.test(target))
      ) {
        return null;
      }

      return scrubInviteFragmentsDeep(event);
    },
    beforeSendSpan: withStaticSpan((span) => scrubInviteFragmentsDeep(span)),
    // Scope tags still apply to transactions in this supported compatibility mode.
    traceLifecycle: "static" as const,
    attachStacktrace: false,
    // No profiling integration was installed in v10. Keep profiling disabled.
    profileSessionSampleRate: 0,
    profileLifecycle: "trace" as const,
  } satisfies SentryOptions;
}
