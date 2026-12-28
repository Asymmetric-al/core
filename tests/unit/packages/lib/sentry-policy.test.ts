import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  init,
  replayIntegration,
  browserSessionIntegration,
  addIntegration,
  captureRouterTransitionStart,
} = vi.hoisted(() => ({
  init: vi.fn<
    (
      options: ReturnType<
        typeof import("../../../../packages/lib/monitoring/sentry-policy").getSentryCompatibilityOptions
      > & {
        tracesSampleRate?: number;
        replaysOnErrorSampleRate?: number;
        replaysSessionSampleRate?: number;
      },
    ) => void
  >(),
  replayIntegration: vi.fn(() => ({ name: "Replay" })),
  browserSessionIntegration: vi.fn(() => ({ name: "BrowserSession" })),
  addIntegration: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Loading each app initializer must expose integration registration and router handoff without starting Replay or sending events under the fixture DSN.
vi.mock("@sentry/nextjs", () => ({
  init,
  replayIntegration,
  browserSessionIntegration,
  addIntegration,
  captureRouterTransitionStart,
  withStaticSpan: <SpanHook>(hook: SpanHook) => hook,
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SENTRY_DSN", "https://public@example.invalid/1");
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.invalid/1");
  init.mockClear();
  replayIntegration.mockClear();
  browserSessionIntegration.mockClear();
  addIntegration.mockClear();
  captureRouterTransitionStart.mockClear();
});

afterEach(() => vi.unstubAllEnvs());

const appInitializers = [
  {
    name: "admin browser",
    load: () => import("../../../../apps/admin/instrumentation-client"),
  },
  {
    name: "donor browser",
    load: () => import("../../../../apps/donor/instrumentation-client"),
  },
  {
    name: "missionary browser",
    load: () => import("../../../../apps/missionary/instrumentation-client"),
  },
  {
    name: "admin server",
    load: () => import("../../../../apps/admin/sentry.server.config"),
  },
  {
    name: "donor server",
    load: () => import("../../../../apps/donor/sentry.server.config"),
  },
  {
    name: "missionary server",
    load: () => import("../../../../apps/missionary/sentry.server.config"),
  },
  {
    name: "admin edge",
    load: () => import("../../../../apps/admin/sentry.edge.config"),
  },
  {
    name: "donor edge",
    load: () => import("../../../../apps/donor/sentry.edge.config"),
  },
  {
    name: "missionary edge",
    load: () => import("../../../../apps/missionary/sentry.edge.config"),
  },
  {
    name: "shared monitoring",
    load: async () => {
      const { initSentry } =
        await import("../../../../packages/lib/monitoring/sentry");

      initSentry();
    },
  },
];

type InitOptions = Parameters<typeof init>[0];

function checkDonorPolicy(options: InitOptions | undefined) {
  expect(replayIntegration).not.toHaveBeenCalled();
  expect(options).not.toHaveProperty("replaysOnErrorSampleRate");
  expect(options).not.toHaveProperty("replaysSessionSampleRate");
}

function checkBrowserPolicy(name: string, options: InitOptions | undefined) {
  if (!name.endsWith("browser")) {
    return;
  }

  expect(browserSessionIntegration).toHaveBeenCalledWith({
    lifecycle: "route",
  });

  if (name === "donor browser") {
    checkDonorPolicy(options);

    return;
  }

  expect(replayIntegration).toHaveBeenCalledOnce();
  expect(options?.replaysOnErrorSampleRate).toBe(1);
  expect(options?.replaysSessionSampleRate).toBe(0.1);
}

describe("Sentry collection and compatibility policy", () => {
  it.each(appInitializers)(
    "keeps $name from enabling new sensitive collection",
    async ({ name, load }) => {
      await load();
      expect(init).toHaveBeenCalledOnce();
      const options = init.mock.calls[0]?.[0];
      expect(options?.dataCollection).toMatchObject({
        userInfo: false,
        cookies: false,
        httpBodies: [],
        genAI: { inputs: false, outputs: false },
        mcp: { inputs: false, outputs: false },
        databaseQueryData: false,
        queues: false,
        graphQL: { document: false, variables: false },
      });
      expect(options?.dataCollection.httpHeaders.request.deny).toEqual(
        expect.arrayContaining(["-ip", "referer", "referrer"]),
      );
      expect(options?.dataCollection.httpHeaders.response.deny).toContain(
        "-user",
      );
      expect(options?.dataCollection.urlQueryParams.deny).toContain(
        "forwarded",
      );
      expect(options?.traceLifecycle).toBe("static");
      expect(options?.attachStacktrace).toBe(false);
      expect(options?.profileSessionSampleRate).toBe(0);
      expect(options).not.toHaveProperty("sendDefaultPii");
      expect(options).not.toHaveProperty("profilesSampleRate");

      checkBrowserPolicy(name, options);

      expect(options?.tracesSampleRate).toBe(0.1);
    },
  );

  it.each(["url.search", "search", "query", "query_string"])(
    "filters %s beside a read-only signed upload address",
    async (key) => {
      const { scrubInviteFragmentsDeep } =
        await import("../../../../packages/lib/monitoring/sentry-policy");

      const query = "token=made-up-upload-value";

      const event = Object.defineProperty({ [key]: query }, "url", {
        value:
          "https://project.supabase.example/storage/v1/object/upload/sign/staff-import-files/mock/file/part",
        enumerable: true,
      });

      expect(scrubInviteFragmentsDeep(event)[key]).toBe("[Filtered]");
      expect(scrubInviteFragmentsDeep({ [key]: query })[key]).toBe(query);
    },
  );

  it("filters separate query fields throughout a signed upload event, span and breadcrumb", async () => {
    const { getSentryCompatibilityOptions } =
      await import("../../../../packages/lib/monitoring/sentry-policy");

    const options = getSentryCompatibilityOptions();

    const url =
      "https://project.supabase.example/storage/v1/object/upload/sign/staff-import-files/mock/file/part";

    const query = "token=made-up-upload-value";

    const data = () => ({
      "url.query": query,
      "http.query": query,
      query_string: query,
    });

    const seen = [
      options.beforeSend({
        type: undefined,
        request: { url, query_string: query },
        extra: data(),
      }),
      options.beforeBreadcrumb({
        category: "fetch",
        message: encodeURIComponent(url),
        data: data(),
      }),
      options.beforeSendSpan({
        span_id: "0011223344556677",
        trace_id: "00112233445566770011223344556677",
        start_timestamp: 1,
        end_timestamp: 2,
        name: url,
        is_segment: false,
        status: "ok",
        attributes: data(),
      }),
    ];

    expect(JSON.stringify(seen)).not.toContain("made-up-upload-value");
    expect(options.dataCollection.urlQueryParams.deny).toContain("token");
    expect(
      options.beforeBreadcrumb({
        category: "fetch",
        data: { "http.query": "page=1" },
      })?.data?.["http.query"],
    ).toBe("page=1");
  });

  it.each(["plain", "percent-encoded"])(
    "keeps the signed address of an upload out of a recording and a breadcrumb: %s",
    async (form) => {
      const { getInviteSafeReplayOptions, getSentryCompatibilityOptions } =
        await import("../../../../packages/lib/monitoring/sentry-policy");

      const address =
        "https://project.supabase.example/storage/v1/object/upload/sign/staff-import-files/tenant-1/file-1/part-1?token=signed-token";

      const written = form === "plain" ? address : encodeURIComponent(address);
      const options = getSentryCompatibilityOptions();

      const seen = JSON.stringify([
        getInviteSafeReplayOptions().beforeAddRecordingEvent?.({
          type: 5,
          timestamp: 1,
          data: {
            tag: "performanceSpan",
            payload: {
              op: "resource.fetch",
              description: written,
              startTimestamp: 1,
              endTimestamp: 2,
              data: {},
            },
          },
        }),
        options.beforeBreadcrumb({
          category: "fetch",
          message: `PUT ${written} failed`,
          data: { url: written, method: "PUT" },
        }),
      ]);

      expect(seen).toContain("resource.fetch");
      expect(seen).toContain("project.supabase.example");
      expect(seen).toContain(" failed");
      expect(seen).not.toMatch(/signed-token|tenant-1|file-1|part-1/);
    },
  );

  it("does not initialize application telemetry when DSNs are absent", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");

    for (const { name, load } of appInitializers) {
      if (name !== "shared monitoring") {
        await load();
      }
    }

    expect(init).not.toHaveBeenCalled();
    expect(replayIntegration).not.toHaveBeenCalled();
  });

  it("without a DSN the missionary browser still hands each navigation to Sentry and installs nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");

    const client =
      await import("../../../../apps/missionary/instrumentation-client");

    expect(() =>
      client.onRouterTransitionStart("/dashboard", "push"),
    ).not.toThrow();
    expect(captureRouterTransitionStart).toHaveBeenCalledWith(
      "/dashboard",
      "push",
    );
    expect(init).not.toHaveBeenCalled();
    expect(addIntegration).not.toHaveBeenCalled();
  });
});
