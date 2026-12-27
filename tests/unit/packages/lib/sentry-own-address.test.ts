// @vitest-environment jsdom

import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  ERROR_TUNNEL_PATH,
  getSentryCompatibilityOptions,
  isSignInScreen,
} from "../../../../packages/lib/monitoring/sentry-policy";

type InitOptions = {
  integrations: { name: string }[];
  tunnel?: string;
  replaysOnErrorSampleRate?: number;
};

type ReplayOptions = ReturnType<
  typeof import("../../../../packages/lib/monitoring/sentry-policy").getInviteSafeReplayOptions
>;

const sdk = vi.hoisted(() => ({
  inits: new Array<InitOptions>(),
  replays: new Array<{ name: string; options: ReplayOptions }>(),
  installed: new Array<string>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record each app's tunnel and the point Replay is installed without starting a recording or exporting events during sign-in navigation.
vi.mock("@sentry/nextjs", () => ({
  init: (options: InitOptions) => {
    sdk.inits.push(options);
  },
  replayIntegration: (options: ReplayOptions) => {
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
  addIntegration: (integration: { name: string }) => {
    sdk.installed.push(integration.name);
  },
  browserSessionIntegration: () => ({ name: "BrowserSession" }),
  withStaticSpan: <SpanHook>(hook: SpanHook) => hook,
  captureRouterTransitionStart: () => undefined,
}));

const APPS = {
  admin: () => import("../../../../apps/admin/instrumentation-client"),
  donor: () => import("../../../../apps/donor/instrumentation-client"),
  missionary: () =>
    import("../../../../apps/missionary/instrumentation-client"),
};

const originalUrl = window.location.href;

const originalHistory = ["pushState", "replaceState"].map((method) => ({
  method,
  descriptor: Object.getOwnPropertyDescriptor(window.history, method),
}));

function restoreHistory() {
  for (const { method, descriptor } of originalHistory) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(window.history, method);
    } else {
      Object.defineProperty(window.history, method, descriptor);
    }
  }
}

beforeEach(() => {
  sdk.inits.length = 0;
  sdk.replays.length = 0;
  sdk.installed.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.invalid/1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
});

afterEach(() => {
  restoreHistory();
  window.history.replaceState({}, "", originalUrl);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function initOptions(app: keyof typeof APPS, basePath = "") {
  vi.resetModules();
  vi.stubEnv("CORE_APP_BASE_PATH", basePath);
  await APPS[app]();
  expect(sdk.inits).toHaveLength(1);

  const options = sdk.inits[0];
  assert.isDefined(options);

  return options;
}

function integrationNames(options: InitOptions) {
  return options.integrations.map((integration) => integration.name);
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
    "%s leaves Replay out of its first integrations and adds it once a page that is not a sign-in screen is shown",
    async (app) => {
      window.history.replaceState({}, "", "/login");
      const options = await initOptions(app);
      expect(integrationNames(options)).not.toContain("Replay");
      expect(sdk.replays).toHaveLength(1);
      expect(options.replaysOnErrorSampleRate).toBe(1);
      expect(sdk.installed).toEqual([]);
      window.history.pushState({}, "", "/donors");
      await vi.waitFor(() => expect(sdk.installed).toEqual(["Replay"]));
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
    "/%6fperator",
    "/%6Fperator/x",
    "/operator/%E0%A4%A",
    "/%6cogin",
    "/l%6fgin/",
    "/%72egister",
    "/forgot-password/%72eset",
    "/%69nvite/selector-1",
    "/%61uth/callback",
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
    "/%6fperators",
    "/x/%6cogin",
    "/%6coginx",
    "/%2Flogin",
    "/00000000-0000-4000-8000-000000000001/donors",
  ])("%s is not", (pathname) => {
    expect(isSignInScreen(pathname)).toBe(false);
  });

  it("reads the address under the app's base path", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    expect(isSignInScreen("/admin/login")).toBe(true);
    expect(isSignInScreen("/admin/%6fperator")).toBe(true);
    expect(isSignInScreen("/admin/%6cogin/")).toBe(true);
    expect(isSignInScreen("/admin/donors")).toBe(false);
  });
});

describe("the server traces no request to the tunnel", () => {
  it.each([
    "POST /api/monitoring",
    "POST /admin/api/monitoring",
    "POST /missionary/api/monitoring",
    "GET /api/monitoring",
  ])("drops the transaction %s", (transaction) => {
    const options = getSentryCompatibilityOptions();
    expect(
      options.beforeSendTransaction({ type: "transaction", transaction }),
    ).toBeNull();
  });

  it.each([
    "POST /api/monitoring/x",
    "POST /api/monitoringx",
    "POST /api/csp-report",
    "GET /x/api/monitoring",
  ])("keeps the transaction %s", (transaction) => {
    const options = getSentryCompatibilityOptions();
    expect(
      options.beforeSendTransaction({ type: "transaction", transaction }),
    ).toEqual({ type: "transaction", transaction });
  });

  function proxyTransaction(target?: string) {
    return {
      type: "transaction" as const,
      transaction: "middleware POST",
      contexts: {
        trace: {
          trace_id: "0123456789abcdef0123456789abcdef",
          span_id: "0123456789abcdef",
          data: target === undefined ? {} : { "http.target": target },
        },
      },
    };
  }

  it.each(["/admin/api/monitoring", "/missionary/api/monitoring"])(
    "drops the front's proxy transaction that hands %s to its dashboard",
    (target) => {
      const options = getSentryCompatibilityOptions();
      expect(
        options.beforeSendTransaction(proxyTransaction(target)),
      ).toBeNull();
    },
  );

  it.each([
    "/admin/api/monitoring/x",
    "/admin/donors",
    "/api/csp-report",
    "/x/admin/api/monitoring",
    undefined,
  ])("keeps the front's proxy transaction for %s", (target) => {
    const options = getSentryCompatibilityOptions();
    expect(options.beforeSendTransaction(proxyTransaction(target))).toEqual(
      proxyTransaction(target),
    );
  });
});
