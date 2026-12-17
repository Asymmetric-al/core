// @vitest-environment jsdom

import { isText } from "../../../../packages/auth/guards";
import { z } from "zod";
import {
  assert,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Metric } from "../../../../packages/lib/node_modules/web-vitals";
import { initWebVitals } from "../../../../packages/lib/monitoring/web-vitals";

type Observe = (callback: (metric: Metric) => void) => void;

const observers = vi.hoisted(() => ({
  onCLS: vi.fn<Observe>(),
  onINP: vi.fn<Observe>(),
  onLCP: vi.fn<Observe>(),
  onFCP: vi.fn<Observe>(),
  onTTFB: vi.fn<Observe>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: jsdom cannot generate LCP and interaction entries across page restoration. Capture the metric observers to replay deltas and verify each registration and beacon.
vi.mock("web-vitals", () => observers);

beforeEach(() => {
  Object.values(observers).forEach((observer) => {
    observer.mockReset();
  });
});

afterEach(() => vi.unstubAllGlobals());

const metric = (overrides: Partial<Metric> = {}): Metric => ({
  name: "LCP",
  value: 2700,
  rating: "needs-improvement",
  delta: 2700,
  id: "metric-load",
  entries: [],
  navigationType: "navigate",
  navigationId: 1,
  ...overrides,
});

function report(name: keyof typeof observers, value: Metric) {
  const handler = observers[name].mock.calls[0]?.[0];
  assert.isDefined(handler);

  handler(value);
}

describe("web-vitals analytics adapter", () => {
  it("preserves each metric identity and delta across load, SPA and BFCache reports", async () => {
    const sendBeacon = vi.fn((_url: string, _body: Blob) => true);
    vi.stubGlobal("navigator", { sendBeacon, userAgent: "fixture-browser" });
    const violation = vi.fn<() => void>();
    initWebVitals({
      analyticsEndpoint: "/metrics-fixture",
      onViolation: violation,
    });

    const values = [
      metric(),
      metric({ id: "metric-load", value: 2800, delta: 100 }),
      metric({
        id: "metric-spa",
        value: 1500,
        delta: 1500,
        navigationType: "soft-navigation",
        navigationId: 2,
      }),
      metric({
        id: "metric-bfcache",
        value: 100,
        delta: 100,
        navigationType: "back-forward-cache",
        navigationId: 3,
      }),
    ];

    values.forEach((value) => report("onLCP", value));
    expect(sendBeacon).toHaveBeenCalledTimes(4);

    const payloads = await Promise.all(
      sendBeacon.mock.calls.map(async ([, body]) => {
        expect(body).toBeInstanceOf(Blob);
        expect(body.type).toBe("application/json");

        return z
          .object({
            id: z.string(),
            delta: z.number(),
            navigationType: z.string(),
          })
          .parse(JSON.parse(await body.text()));
      }),
    );

    expect(
      payloads.map(({ id, delta, navigationType }) => ({
        id,
        delta,
        navigationType,
      })),
    ).toEqual(
      values.map(({ id, delta, navigationType }) => ({
        id,
        delta,
        navigationType,
      })),
    );
    expect(violation).toHaveBeenCalledTimes(2);
    expect(violation).toHaveBeenNthCalledWith(1, values[0], 2500);
    expect(violation).toHaveBeenNthCalledWith(2, values[1], 2500);
    expect(observers.onLCP).toHaveBeenCalledWith(expect.any(Function));
  });

  it("uses a keepalive fetch when sendBeacon is unavailable", () => {
    const fakeFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, { status: 204 }),
    );

    vi.stubGlobal("navigator", { userAgent: "fixture-browser" });
    vi.stubGlobal("fetch", fakeFetch);
    initWebVitals({ analyticsEndpoint: "/metrics-fixture" });
    report("onCLS", metric({ name: "CLS", value: 0.12, delta: 0.12 }));
    const body = fakeFetch.mock.calls[0]?.[1]?.body;

    if (!isText(body)) {
      throw new TypeError("Expected a JSON metrics body");
    }

    expect(fakeFetch).toHaveBeenCalledWith("/metrics-fixture", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      keepalive: true,
    });
    const payload: unknown = JSON.parse(body);
    expect(payload).toMatchObject({
      name: "CLS",
      value: 0.12,
      delta: 0.12,
      id: "metric-load",
    });
  });

  it("registers current metrics without sending analytics when no endpoint is configured", () => {
    const fakeFetch = vi.fn();
    const sendBeacon = vi.fn();
    vi.stubGlobal("fetch", fakeFetch);
    vi.stubGlobal("navigator", { sendBeacon, userAgent: "fixture-browser" });
    initWebVitals();

    for (const observer of Object.values(observers)) {
      expect(observer).toHaveBeenCalledOnce();
    }

    report("onINP", metric({ name: "INP", value: 200, delta: 200 }));
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});
