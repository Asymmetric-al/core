// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ERROR_TUNNEL_PATH,
  getSentryCompatibilityOptions,
  isSignInScreen,
  signInPausedReplay,
} from "../../../../packages/lib/monitoring/sentry-policy";

import type { replayIntegration } from "@sentry/nextjs";

type RecordingHook = NonNullable<
  NonNullable<
    Parameters<typeof replayIntegration>[0]
  >["beforeAddRecordingEvent"]
>;
type RecordingEvent = Parameters<RecordingHook>[0];

const sdk = vi.hoisted(() => ({
  inits: [] as Array<Record<string, unknown>>,
  replays: [] as Array<{ name: string; options: Record<string, unknown> }>,
}));

vi.mock("@sentry/nextjs", () => ({
  init: (options: Record<string, unknown>) => {
    sdk.inits.push(options);
  },
  replayIntegration: (options: Record<string, unknown>) => {
    const replay = {
      name: "Replay",
      options,
      getRecordingMode: () => undefined,
      start: () => undefined,
      startBuffering: () => undefined,
      stop: async () => undefined,
    };
    sdk.replays.push(replay);
    return replay;
  },
  browserSessionIntegration: () => ({ name: "BrowserSession" }),
  captureRouterTransitionStart: () => undefined,
}));

const APPS = {
  admin: () => import("../../../../apps/admin/instrumentation-client"),
  donor: () => import("../../../../apps/donor/instrumentation-client"),
  missionary: () =>
    import("../../../../apps/missionary/instrumentation-client"),
};

const originalUrl = window.location.href;

beforeEach(() => {
  sdk.inits.length = 0;
  sdk.replays.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.invalid/1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
});

afterEach(() => {
  window.history.replaceState({}, "", originalUrl);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function initOptions(app: keyof typeof APPS, basePath = "") {
  vi.resetModules();
  vi.stubEnv("CORE_APP_BASE_PATH", basePath);
  await APPS[app]();
  expect(sdk.inits).toHaveLength(1);
  return sdk.inits[0]!;
}

function integrationNames(options: Record<string, unknown>) {
  return (options.integrations as Array<{ name: string }>).map(
    (integration) => integration.name,
  );
}

describe("each app sends its errors to its own address (AL-2671 N6 part 3c)", () => {
  it.each(["admin", "donor", "missionary"] as const)(
    "%s names its own tunnel, with routing off and under its base path",
    async (app) => {
      expect(ERROR_TUNNEL_PATH).toBe("/api/monitoring");
      expect((await initOptions(app)).tunnel).toBe("/api/monitoring");
      sdk.inits.length = 0;
      const base = app === "donor" ? "" : `/${app}`;
      expect((await initOptions(app, base)).tunnel).toBe(
        `${base}/api/monitoring`,
      );
    },
  );

  it("the donor app records no session replay", async () => {
    const options = await initOptions("donor");
    expect(integrationNames(options)).not.toContain("Replay");
    expect(sdk.replays).toEqual([]);
    expect(options).not.toHaveProperty("replaysSessionSampleRate");
    expect(options).not.toHaveProperty("replaysOnErrorSampleRate");
  });

  it.each(["admin", "missionary"] as const)(
    "%s records replays paused on its sign-in screens",
    async (app) => {
      const options = await initOptions(app);
      expect(integrationNames(options)).toContain("Replay");
      expect(sdk.replays).toHaveLength(1);
      window.history.replaceState({}, "", "/login");
      const hook = sdk.replays[0]!.options.beforeAddRecordingEvent as (
        event: unknown,
      ) => unknown;
      expect(hook({ type: 3, timestamp: 1, data: {} })).toBeNull();
      expect(options.replaysOnErrorSampleRate).toBe(1);
    },
  );
});

describe("which screens are sign-in screens", () => {
  it.each([
    "/login",
    "/login/",
    "/register",
    "/forgot-password",
    "/forgot-password/reset",
    "/invite/selector-1",
    "/auth/callback",
    "/auth/link/selector-1",
    "/operator",
    "/operator/x",
  ])("%s is one", (pathname) => {
    expect(isSignInScreen(pathname)).toBe(true);
  });

  it.each([
    "/",
    "/donors",
    "/no-access",
    "/choose-organization",
    "/loginx",
    "/x/login",
    "/invite",
    "/operators",
    "/00000000-0000-4000-8000-000000000001/donors",
  ])("%s is not", (pathname) => {
    expect(isSignInScreen(pathname)).toBe(false);
  });

  it("reads the address under the app's base path", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    expect(isSignInScreen("/admin/login")).toBe(true);
    expect(isSignInScreen("/admin/donors")).toBe(false);
  });
});

function fakeReplay(mode: "session" | "buffer" | undefined) {
  const calls: string[] = [];
  let hook: ((event: RecordingEvent) => unknown) | undefined;
  signInPausedReplay((options) => {
    hook = options.beforeAddRecordingEvent as typeof hook;
    return {
      getRecordingMode: () => mode,
      start: () => {
        calls.push("start");
      },
      startBuffering: () => {
        calls.push("startBuffering");
      },
      stop: async () => {
        calls.push("stop");
      },
    };
  });
  const record = (text: string) =>
    hook!({
      type: 3,
      timestamp: 1,
      data: { source: 0, text },
    } as unknown as RecordingEvent);
  return { calls, record };
}

describe("a replay paused on sign-in screens", () => {
  it.each([
    ["session", ["stop", "start"]],
    ["buffer", ["stop", "startBuffering"]],
  ] as const)(
    "records nothing on a sign-in screen and, sampled for %s, starts again from a fresh snapshot after it",
    async (mode, restart) => {
      window.history.replaceState({}, "", "/login");
      const { calls, record } = fakeReplay(mode);
      expect(record("the sign-in form")).toBeNull();
      expect(record("a typed address")).toBeNull();
      expect(calls).toEqual([]);

      window.history.replaceState({}, "", "/donors");
      expect(record("the first change after sign-in")).toBeNull();
      expect(record("a change before the restart")).toBeNull();
      await vi.waitFor(() => expect(calls).toEqual(restart));
      expect(record("the fresh snapshot")).toEqual({
        type: 3,
        timestamp: 1,
        data: { source: 0, text: "the fresh snapshot" },
      });
      expect(calls).toEqual(restart);
    },
  );

  it("restarts nothing for a session that was not sampled", async () => {
    window.history.replaceState({}, "", "/login");
    const { calls, record } = fakeReplay(undefined);
    expect(record("the sign-in form")).toBeNull();
    window.history.replaceState({}, "", "/donors");
    record("after");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([]);
  });

  it("records a page that is not a sign-in screen as before, scrubbed", async () => {
    window.history.replaceState({}, "", "/donors");
    const { calls, record } = fakeReplay("session");
    expect(record("/invite/selector-1#verifier-secret")).toEqual({
      type: 3,
      timestamp: 1,
      data: { source: 0, text: "/invite/selector-1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([]);
  });
});

describe("the server traces no request to the tunnel", () => {
  it.each([
    "POST /api/monitoring",
    "POST /admin/api/monitoring",
    "POST /missionary/api/monitoring",
    "GET /api/monitoring",
  ])("drops the transaction %s", (transaction) => {
    const { beforeSendTransaction } = getSentryCompatibilityOptions();
    expect(
      beforeSendTransaction({ type: "transaction", transaction }, {}),
    ).toBeNull();
  });

  it.each([
    "POST /api/monitoring/x",
    "POST /api/monitoringx",
    "POST /api/csp-report",
    "GET /x/api/monitoring",
  ])("keeps the transaction %s", (transaction) => {
    const { beforeSendTransaction } = getSentryCompatibilityOptions();
    expect(
      beforeSendTransaction({ type: "transaction", transaction }, {}),
    ).toEqual({ type: "transaction", transaction });
  });
});
