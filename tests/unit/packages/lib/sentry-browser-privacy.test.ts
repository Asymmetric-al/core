// @vitest-environment jsdom

import { randomUUID } from "node:crypto";

import { z } from "zod";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  clearPendingInviteFragment,
  getInviteSafeReplayOptions,
  getSentryCompatibilityOptions,
} from "../../../../packages/lib/monitoring/sentry-policy";

type BrowserSdk = {
  init: (options?: {
    dsn?: string;
    tracesSampleRate?: number;
    transport?: () => object;
  }) => object | undefined;
  close: (timeout: number) => Promise<boolean>;
  addBreadcrumb: (breadcrumb: {
    category?: string;
    message?: string;
    data?: Record<string, string>;
  }) => void;
  captureException: (error: unknown) => string;
  captureRouterTransitionStart: (href: string, navigationType: string) => void;
  captureMessage: (message: string) => string;
  flush: (timeout: number) => Promise<boolean>;
  getReplay?: () => { flush: () => Promise<void> } | undefined;
  getCurrentScope: () => { clearBreadcrumbs: () => void };
  startSpan: (
    options: {
      name: string;
      op: string;
      forceTransaction?: boolean;
      experimental?: { standalone: boolean };
      attributes: Record<string, string>;
    },
    run: () => void,
  ) => void;
};

const { browserSentry, capturedEnvelopes, spyState } = await vi.hoisted(
  async () => {
    const { z: schema } = await import("zod");
    const { readFileSync: readSync } = process.getBuiltinModule("node:fs");

    const { createRequire: makeReq } = process.getBuiltinModule("node:module");

    const nodePath = process.getBuiltinModule("node:path");

    const req = makeReq(nodePath.resolve("packages/lib/package.json"));
    const pkgJson = req.resolve("@sentry/nextjs/package.json");

    const { exports: exportsMap } = schema
      .object({
        exports: schema.object({
          ".": schema.object({
            browser: schema.object({ require: schema.string() }),
          }),
        }),
      })
      .parse(JSON.parse(readSync(pkgJson, "utf-8")));

    const entry = nodePath.resolve(
      nodePath.dirname(pkgJson),
      exportsMap["."].browser.require,
    );

    return {
      browserSentry: (await vi.importActual<{ default: BrowserSdk }>(entry))
        .default,
      capturedEnvelopes: new Array<unknown>(),
      spyState: {
        interceptInitWithSpy: false,
        interceptRouter: false,
        routerTransitionSpy:
          vi.fn<(href: string, navigationType: string) => void>(),
      },
    };
  },
);

// Exercise the installed public browser export used by instrumentation-client,
// independently of Vitest's default Node export condition.
const Sentry = browserSentry;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Route Next instrumentation through the real browser SDK and local envelope transport. Node resolves the server entry and cannot exercise browser URL and breadcrumb filtering by itself.
vi.mock("@sentry/nextjs", () => ({
  ...browserSentry,
  captureRouterTransitionStart: (href: string, navigationType: string) => {
    if (spyState.interceptRouter) {
      spyState.routerTransitionSpy(href, navigationType);

      return;
    }

    browserSentry.captureRouterTransitionStart(href, navigationType);
  },
  init: (options?: Parameters<typeof browserSentry.init>[0]) => {
    if (!spyState.interceptInitWithSpy) {
      return browserSentry.init(options);
    }

    return browserSentry.init({
      ...options,
      transport: () => ({
        send: async (envelope: unknown) => {
          capturedEnvelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
  },
}));

const originalUrl = window.location.href;

afterEach(async () => {
  spyState.interceptInitWithSpy = false;
  spyState.interceptRouter = false;
  spyState.routerTransitionSpy.mockClear();
  capturedEnvelopes.length = 0;
  clearPendingInviteFragment();
  Sentry.getCurrentScope().clearBreadcrumbs();
  await Sentry.close(1000);
  window.history.replaceState({}, "", originalUrl);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("real Sentry browser HTTP context under Core's collection policy", () => {
  it("filters collected page queries and denies Referer before delivering a local envelope", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network disabled in the browser privacy fixture"),
    );
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://core.example.test/checkout?campaign=fall&jwt=referer-secret&remote-user=referer-user",
    );
    window.history.replaceState(
      {},
      "",
      "/reports?campaign=fall&jwt=page-secret&forwarded=page-ip",
    );
    const envelopes: unknown[] = [];
    Sentry.init({
      ...getSentryCompatibilityOptions(),
      dsn: "https://public@example.invalid/1",
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });

    Sentry.captureMessage("local browser privacy fixture");
    await Sentry.flush(1000);

    const events = envelopes.flatMap((envelope) => {
      const [, items] = z
        .tuple([
          z.unknown(),
          z.array(z.tuple([z.object({ type: z.string() }), z.unknown()])),
        ])
        .parse(envelope);

      return items.flatMap(([header, payload]) => {
        if (header.type !== "event") {
          return [];
        }

        return [
          z
            .looseObject({
              request: z
                .looseObject({
                  url: z.string().optional(),
                  headers: z.record(z.string(), z.string()).optional(),
                  query_string: z.unknown().optional(),
                  data: z.unknown().optional(),
                })
                .optional(),
            })
            .parse(payload),
        ];
      });
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.request?.url).toBe(
      `${window.location.origin}/reports?campaign=fall&jwt=[Filtered]&forwarded=[Filtered]`,
    );
    expect(events[0]?.request?.headers?.Referer).toBe("[Filtered]");
    expect(JSON.stringify(envelopes)).not.toMatch(
      /page-secret|page-ip|referer-secret|referer-user/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes a payment's client secret out of the collected page address and out of breadcrumbs (AL-2681 fix round X8)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network disabled in the browser privacy fixture"),
    );
    const secret = ["pi_3Fix", "secret", "Round8"].join("_");
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=f1&payment_intent=pi_3Fix&payment_intent_client_secret=${secret}&redirect_status=succeeded`,
    );
    const envelopes: unknown[] = [];
    Sentry.init({
      ...getSentryCompatibilityOptions(),
      dsn: "https://public@example.invalid/1",
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
    Sentry.addBreadcrumb({
      category: "navigation",
      data: {
        from: `/checkout?payment_intent_client_secret=${secret}`,
        to: "/checkout?fund_id=f1",
      },
    });
    Sentry.addBreadcrumb({
      category: "fetch",
      message: `GET https://api.stripe.com/v1/payment_intents/pi_3Fix?client_secret=${secret}`,
    });
    Sentry.captureMessage("local client secret fixture");
    await Sentry.flush(1000);
    expect(envelopes).not.toEqual([]);
    expect(JSON.stringify(envelopes)).not.toContain(secret);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes a cared-for worker's id out of every address it delivers: page, API, sign-in return, breadcrumb, error text, transaction and interaction span (AL-2899 criterion 3)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network disabled in the browser privacy fixture"),
    );
    const worker = randomUUID();
    const organization = randomUUID();
    const page = `/${organization}~member_care/care/directory/${worker}`;
    const api = `/api/admin/member-care/directory/${worker}?section=goals`;
    const signIn = `/login?next=${encodeURIComponent(page)}`;
    const typed = page.replace("/care/directory/", "/%63are/director%79/");
    window.history.replaceState({}, "", page);
    const envelopes: unknown[] = [];
    Sentry.init({
      ...getSentryCompatibilityOptions(),
      dsn: "https://public@example.invalid/1",
      tracesSampleRate: 1,
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
    Sentry.addBreadcrumb({
      category: "navigation",
      data: { from: page, to: signIn },
    });
    Sentry.addBreadcrumb({
      category: "navigation",
      data: { from: signIn, to: typed },
    });
    Sentry.addBreadcrumb({ category: "fetch", message: `GET ${api}` });
    Sentry.startSpan(
      {
        name: page,
        op: "navigation",
        forceTransaction: true,
        attributes: {
          "url.full": `${window.location.origin}${page}`,
          "url.path": page,
        },
      },
      () => {
        Sentry.startSpan(
          { name: `GET ${api}`, op: "http.client", attributes: { url: api } },
          () => undefined,
        );
        Sentry.captureException(
          new Error(`Couldn't load ${window.location.origin}${api}`),
        );
      },
    );
    Sentry.startSpan(
      {
        name: "button.save",
        op: "ui.interaction.click",
        experimental: { standalone: true },
        attributes: {
          "sentry.transaction": page,
          "sentry.segment.name": page,
          "return.address": encodeURIComponent(signIn),
        },
      },
      () => undefined,
    );
    await Sentry.flush(1000);

    const delivered = JSON.stringify(envelopes);
    expect(delivered).toContain("ui.interaction.click");
    expect(delivered).toContain('"type":"transaction"');
    expect(delivered).toContain("Couldn't load");
    expect(delivered).toContain("/care/directory/[Filtered]");
    expect(delivered).toContain("/%63are/director%79/[Filtered]");
    expect(delivered).toContain(
      "/api/admin/member-care/directory/[Filtered]?section=goals",
    );
    expect(delivered).not.toContain(worker);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes a sealed conversation's id out of the address of the next page of its list, in breadcrumbs and in events (AL-2899)", () => {
    const record = randomUUID();
    const query = `closed=false&intake_id=${record}`;
    const address = `/api/admin/member-care/intakes?${query}`;
    const options = getSentryCompatibilityOptions();

    const delivered = JSON.stringify([
      options.beforeBreadcrumb({
        category: "fetch",
        data: { url: address, "http.query": `?${query}` },
      }),
      options.beforeSend({
        type: undefined,
        message: `Couldn't load ${address}`,
        extra: { back: encodeURIComponent(address) },
      }),
    ]);

    expect(delivered).toContain(
      "/api/admin/member-care/intakes?closed=false&intake_id=[Filtered]",
    );
    expect(delivered).toContain("intake_id%3D[Filtered]");
    expect(delivered).not.toContain(record);
  });

  it("leaves the route names and script addresses of the care pages whole, so an error still finds its source (AL-2899 criterion 3)", () => {
    const names = [
      "/care/directory/:id",
      "/care/directory/[id]",
      "https://core.example.test/_next/static/chunks/app/(app)/care/directory/%5Bid%5D/page-1a2b.js",
      `/donors?donor=${randomUUID()}`,
    ];

    const event = getSentryCompatibilityOptions().beforeSend({
      type: undefined,
      extra: { names: [...names] },
    });

    expect(event.extra?.names).toEqual(names);
  });

  it("the donor app's router-transition hook takes a payment's client secret out of the address it reports (AL-2681 closing round Q6(c))", async () => {
    vi.resetModules();
    const spy = spyState.routerTransitionSpy;
    spyState.interceptRouter = true;

    const mod = await import("../../../../apps/donor/instrumentation-client");
    const secret = ["pi_3Router", "secret", "Q6c"].join("_");
    mod.onRouterTransitionStart(
      `/checkout?fund_id=f1&payment_intent_client_secret=${secret}`,
      "push",
    );
    expect(spy).toHaveBeenCalledOnce();
    const firstCall = spy.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).not.toContain(secret);
  });

  it.each([
    {
      name: "admin",
      load: () => import("../../../../apps/admin/instrumentation-client"),
    },
    {
      name: "missionary",
      load: () => import("../../../../apps/missionary/instrumentation-client"),
    },
    {
      name: "donor",
      load: () => import("../../../../apps/donor/instrumentation-client"),
    },
  ])(
    "R16 ($name): strips and scrubs /invite/ URL fragments before hydration so no event, breadcrumb, transaction, or replay leaks the verifier",
    async ({ load }) => {
      vi.resetModules();
      vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.invalid/1");
      vi.stubEnv("NODE_ENV", "development");
      vi.spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("Network disabled in R16 transport spy fixture"),
      );

      const initialVerifier = "r16-prehydration-verifier-secret-999";
      const navVerifier = "r16-navigation-verifier-secret-888";
      const routerVerifier = "r16-router-verifier-secret-777";
      const replayVerifier = "r16-replay-verifier-secret-666";
      window.history.replaceState(
        {},
        "",
        `/invite/selector-r16-test#${initialVerifier}`,
      );
      spyState.interceptInitWithSpy = true;

      const mod = await load();

      Sentry.addBreadcrumb({
        category: "navigation",
        data: {
          from: `/invite/selector-r16-test#${initialVerifier}`,
          to: `/invite/selector-r16-test#${navVerifier}`,
        },
        message: `Navigated to /invite/selector-r16-test#${navVerifier}`,
      });
      mod.onRouterTransitionStart(
        `/invite/selector-r16-test#${routerVerifier}`,
        "push",
      );

      Sentry.startSpan(
        {
          name: `GET /invite/selector-r16-test#${navVerifier}`,
          op: "navigation",
          forceTransaction: true,
          attributes: {
            "url.full": `${window.location.origin}/invite/selector-r16-test#${navVerifier}`,
          },
        },
        () => {
          try {
            throw new Error(
              `Pre-hydration crash on /invite/selector-r16-test#${initialVerifier}`,
            );
          } catch (error) {
            Sentry.captureException(error);
          }
        },
      );

      const replayOptions = getInviteSafeReplayOptions();

      const scrubbedRecordingEvent = replayOptions.beforeAddRecordingEvent?.({
        type: 5,
        timestamp: Date.now(),
        data: {
          tag: "breadcrumb",
          payload: {
            category: "navigation",
            timestamp: Date.now(),
            type: "default",
            data: {
              from: `${window.location.origin}/invite/selector-r16-test#${replayVerifier}`,
              to: `${window.location.origin}/invite/selector-r16-test#${replayVerifier}`,
            },
          },
        },
      });

      expect(JSON.stringify(scrubbedRecordingEvent)).not.toContain(
        replayVerifier,
      );

      const replay = Sentry.getReplay?.();

      await replay?.flush();

      await Sentry.flush(1000);

      expect(capturedEnvelopes.length).toBeGreaterThan(0);
      const serialized = JSON.stringify(capturedEnvelopes);
      expect(serialized).toContain(
        "Pre-hydration crash on /invite/selector-r16-test",
      );
      expect(serialized).not.toContain(initialVerifier);
      expect(serialized).not.toContain(navVerifier);
      expect(serialized).not.toContain(routerVerifier);
      expect(serialized).not.toContain(replayVerifier);
      expect(window.location.hash).toBe("");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
