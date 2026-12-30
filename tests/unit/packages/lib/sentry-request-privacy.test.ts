import { randomUUID } from "node:crypto";

import { isObjectValue } from "../../../../packages/auth/guards";
import { z } from "zod";

import * as sdk from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getSentryCompatibilityOptions } from "../../../../packages/lib/monitoring/sentry-policy";

const Sentry = z
  .object({
    getClient: z.function(),
    init: z.function({ input: [z.unknown()] }),
    flush: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    close: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    captureEvent: z.function({ input: [z.unknown()] }),
    captureRequestError: z.function({
      input: [z.instanceof(Error), z.unknown(), z.unknown()],
    }),
    getDefaultIntegrations: z.function({
      input: [z.object({})],
      output: z.array(z.object({ name: z.string() })),
    }),
  })
  .parse(sdk);

describe("Sentry request collection with Core's compatibility policy", () => {
  const envelopes: unknown[] = [];
  // Default ContextLines may capture fixture source; runtime sentinels must not
  // also appear as literals in that source or its assertion expressions.
  const hookSecret = randomUUID();
  const refererSecret = randomUUID();
  const stampSecret = `v1.1800000000.${randomUUID().replaceAll("-", "")}`;

  beforeEach(() => {
    envelopes.length = 0;
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network disabled in the Sentry privacy fixture"),
    );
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
  });

  afterEach(async () => {
    await Sentry.close(1000);
    vi.restoreAllMocks();
  });

  it("does not inherit permissive MCP or queue payload collection defaults", () => {
    const client: unknown = Sentry.getClient();

    if (!isObjectValue(client) || !("getDataCollectionOptions" in client)) {
      throw new Error("No Sentry client");
    }

    const read = z
      .function({ output: z.object({ mcp: z.unknown(), queues: z.unknown() }) })
      .parse(client.getDataCollectionOptions);

    const collection = read.call(client);
    expect(collection?.mcp).toEqual({ inputs: false, outputs: false });
    expect(collection?.queues).toBe(false);
  });

  async function captureRequest(headers: Record<string, string>) {
    Sentry.captureEvent({
      message: "local request privacy fixture",
      sdkProcessingMetadata: {
        normalizedRequest: {
          method: "GET",
          url: "https://core.example.test/reports?campaign=fall&jwt=request-secret&forwarded=request-ip",
          query_string: "campaign=fall&jwt=request-secret&forwarded=request-ip",
          headers,
        },
      },
    });
    await Sentry.flush(1000);

    const event = envelopes.flatMap((envelope) => {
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
    })[0];

    expect(event).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();

    return event?.request;
  }

  it("filters sensitive URL/query values, cookies and IP headers while retaining useful request context", async () => {
    const request = await captureRequest({
      authorization: "Bearer authorization-secret",
      cookie: "session=cookie-secret",
      "x-forwarded-for": "203.0.113.7",
      "content-type": "application/json",
    });

    expect(request?.url).toBe(
      "https://core.example.test/reports?campaign=fall&jwt=[Filtered]&forwarded=[Filtered]",
    );
    expect(request?.query_string).toBe(
      "campaign=fall&jwt=[Filtered]&forwarded=[Filtered]",
    );
    expect(request?.headers).toEqual({
      authorization: "[Filtered]",
      "content-type": "application/json",
    });
    expect(request).not.toHaveProperty("cookies");
    expect(request?.data).toBeUndefined();
    expect(JSON.stringify(envelopes)).not.toMatch(
      /request-secret|request-ip|authorization-secret|cookie-secret|203\.0\.113\.7/,
    );
  });

  it.each(["referer", "Referer", "referrer"])(
    "filters %s on the same captureRequestError path exported by every app",
    async (header) => {
      // Keep the production SDK defaults enabled; the custom transport retains
      // actual emitted envelopes locally without sending fixture telemetry.
      expect(
        Sentry.getDefaultIntegrations({}).some(
          (integration) => integration.name === "RequestData",
        ),
      ).toBe(true);
      Sentry.captureRequestError(
        new Error("local Next request-error fixture"),
        {
          method: "GET",
          path: `/reports?campaign=fall&jwt=${hookSecret}`,
          headers: {
            [header]: `https://core.example.test/checkout?campaign=fall&jwt=${refererSecret}`,
            "content-type": "application/json",
          },
        },
        {
          routerKind: "App Router",
          routePath: "/reports",
          routeType: "render",
        },
      );
      await Sentry.flush(1000);

      const serialized = JSON.stringify(envelopes);
      expect(serialized).toContain(
        '"referer":"[Filtered]"'.replace("referer", header),
      );
      expect(serialized).toContain("/reports?campaign=fall&jwt=[Filtered]");
      expect(serialized).not.toContain(hookSecret);
      expect(serialized).not.toContain(refererSecret);
      expect(serialized).toContain("application/json");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("takes a cared-for worker's id out of a failed care request and out of the database address it read (AL-2899 criterion 3)", async () => {
    const worker = randomUUID();
    Sentry.captureRequestError(
      new Error("local care request fixture"),
      {
        method: "GET",
        path: `/api/admin/member-care/directory/${worker}?section=goals`,
        headers: { "content-type": "application/json" },
      },
      {
        routerKind: "App Router",
        routePath: "/api/admin/member-care/directory/[id]",
        routeType: "route",
      },
    );
    Sentry.captureEvent({
      message: "local care read fixture",
      sdkProcessingMetadata: {
        normalizedRequest: {
          method: "GET",
          url: `https://core.example.test/rest/v1/member_care_goals?select=title&missionary_id=eq.${worker}`,
          query_string: `select=title&missionary_id=eq.${worker}`,
          headers: {},
        },
      },
    });
    await Sentry.flush(1000);

    const delivered = JSON.stringify(envelopes);
    expect(delivered).toContain(
      "/api/admin/member-care/directory/[Filtered]?section=goals",
    );
    expect(delivered).toContain("/api/admin/member-care/directory/[id]");
    expect(delivered).toContain("select=title&missionary_id=[Filtered]");
    expect(delivered).not.toContain(worker);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    "/care/cases/",
    "/care/intakes/",
    "/api/admin/member-care/case-files/",
    "/api/admin/member-care/intakes/",
    "/api/admin/member-care/sealed-cases/",
    "/api/admin/member-care/directory/",
    "/api/admin/member-care/emergency-access/",
    "/api/admin/member-care/emergency-access/reviews/",
  ])(
    "takes the id out of a failed request to %s (AL-2899)",
    async (address) => {
      const record = randomUUID();
      Sentry.captureRequestError(
        new Error("local sealed care fixture"),
        { method: "GET", path: `${address}${record}/log`, headers: {} },
        { routerKind: "App Router", routePath: "/[id]", routeType: "route" },
      );
      await Sentry.flush(1000);

      const delivered = JSON.stringify(envelopes);
      expect(delivered).toContain(`${address}[Filtered]/log`);
      expect(delivered).not.toContain(record);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["files", "log"])(
    "keeps both ids out of a sealed case %s page, including separate query fields (AL-2899)",
    async (part) => {
      const [record, cursor, unrelated] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];

      const path = `/api/admin/member-care/sealed-cases/${record}/${part}`;
      const next = `before=2026-12-24T10%3A00%3A00.000Z&id=${cursor}`;
      const page = `https://core.example.test${path}?${next}`;

      Sentry.captureRequestError(
        new Error(`loading ${encodeURIComponent(page)}`),
        { method: "GET", path: `${path}?${next}`, headers: {} },
        {
          routerKind: "App Router",
          routePath: "/[id]/[part]",
          routeType: "route",
        },
      );
      Sentry.captureEvent({
        message: `reading ${page}`,
        contexts: {
          trace: {
            trace_id: "0".repeat(32),
            span_id: "0".repeat(16),
            data: { "url.path": path, "http.query": next, "url.query": next },
          },
        },
        sdkProcessingMetadata: {
          normalizedRequest: {
            method: "GET",
            url: page,
            query_string: next,
            headers: {},
          },
        },
      });
      Sentry.captureEvent({
        message: `reading /reports?id=${unrelated}`,
        extra: { query_string: `id=${unrelated}` },
      });
      await Sentry.flush(1000);

      const delivered = JSON.stringify(envelopes);
      expect(delivered).toContain(`sealed-cases/[Filtered]/${part}`);
      expect(delivered).toContain(`id=${unrelated}`);
      expect(delivered).not.toContain(record);
      expect(delivered).not.toContain(cursor);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["files", "log"])(
    "keeps a case %s cursor private after span processing and route rewriting (AL-2899)",
    async (part) => {
      const record = randomUUID();
      const cursor = randomUUID();
      const route = "/api/admin/member-care/sealed-cases";
      const path = `${route}/${record}/${part}`;
      const template = `${route}/[id]/${part}`;
      const next = `before=2026-12-24T10%3A00%3A00.000Z&id=${cursor}`;

      Sentry.captureEvent({
        type: "transaction",
        transaction: "GET /api/fixture",
        start_timestamp: 1,
        timestamp: 2,
        contexts: {
          trace: {
            trace_id: "0".repeat(32),
            span_id: "0".repeat(16),
            data: { "url.path": path, "url.query": next },
          },
        },
        sdkProcessingMetadata: {
          normalizedRequest: {
            method: "GET",
            url: `https://core.example.test/care/cases/${record}`,
            query_string: next,
            headers: {},
          },
        },
      });
      await Sentry.flush(1000);

      const transaction = JSON.stringify(envelopes);
      expect(transaction).toContain(`sealed-cases/[Filtered]/${part}`);
      expect(transaction).toContain("care/cases/[Filtered]");
      expect(transaction).not.toContain(record);
      expect(transaction).not.toContain(cursor);

      Sentry.captureEvent({
        message: `GET ${template}/?${next} ${encodeURIComponent(`${template}?${next}`)}`,
        extra: { query_string: next },
      });
      await Sentry.flush(1000);

      const delivered = JSON.stringify(envelopes);
      expect(delivered).toContain(template);
      expect(delivered).not.toContain(cursor);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("takes a sealed conversation's id out of the address of the next page of its list (AL-2899)", async () => {
    const record = randomUUID();
    const next = `closed=false&before=2026-12-24T10%3A00%3A00.000Z&intake_id=${record}`;
    Sentry.captureRequestError(
      new Error("local sealed care list fixture"),
      {
        method: "GET",
        path: `/api/admin/member-care/intakes?${next}`,
        headers: {},
      },
      {
        routerKind: "App Router",
        routePath: "/api/admin/member-care/intakes",
        routeType: "route",
      },
    );
    Sentry.captureEvent({
      message: "local sealed care list fixture",
      sdkProcessingMetadata: {
        normalizedRequest: {
          method: "GET",
          url: `https://core.example.test/api/admin/member-care/intakes?${next}`,
          query_string: next,
          headers: {},
        },
      },
    });
    await Sentry.flush(1000);

    const delivered = JSON.stringify(envelopes);
    expect(delivered).toContain("closed=false");
    expect(delivered).toContain("intake_id=[Filtered]");
    expect(delivered).not.toContain(record);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes the QuickBooks code, state and company out of every address of the return (AL-1047)", async () => {
    const [code, state, company] = [randomUUID(), randomUUID(), randomUUID()];
    const path = "/api/admin/accounting/connection/quickbooks/callback";
    const query = `code=${code}&state=${state}&realmId=${company}`;

    Sentry.captureRequestError(
      new Error(
        `local return fixture https://core.example.test${path}?${query}`,
      ),
      { method: "GET", path: `/admin${path}?${query}`, headers: {} },
      { routerKind: "App Router", routePath: path, routeType: "route" },
    );
    Sentry.captureEvent({
      message: `sent to https://appcenter.intuit.com/connect/oauth2?client_id=x&state=${state}`,
      contexts: {
        trace: {
          trace_id: "0".repeat(32),
          span_id: "0".repeat(16),
          data: { "url.path": path, "url.query": query, "http.query": query },
        },
      },
      sdkProcessingMetadata: {
        normalizedRequest: {
          method: "GET",
          url: `https://core.example.test${path}?${query}`,
          query_string: query,
          headers: {},
        },
      },
    });
    await Sentry.flush(1000);

    const delivered = JSON.stringify(envelopes);
    expect(delivered).toContain(path);
    expect(delivered).not.toContain(code);
    expect(delivered).not.toContain(state);
    expect(delivered).not.toContain(company);
  });

  it("takes the Xero code, state and sign-in out of every address (AL-1048)", async () => {
    const [code, state, event] = [randomUUID(), randomUUID(), randomUUID()];
    const path = "/api/admin/accounting/connection/xero/callback";
    const query = `code=${code}&state=${state}`;
    const connections = `https://api.xero.com/connections?authEventId=${event}`;
    const span = { trace_id: "0".repeat(32), span_id: "0".repeat(16) };

    Sentry.captureRequestError(
      new Error(`fixture https://core.example.test${path}?${query}`),
      { method: "GET", path: `/admin${path}?${query}`, headers: {} },
      { routerKind: "App Router", routePath: path, routeType: "route" },
    );
    Sentry.captureEvent({
      message: `sent to https://login.xero.com/identity/connect/authorize?client_id=x&state=${state}, then ${connections} and ${encodeURIComponent(connections)}`,
      contexts: {
        trace: { ...span, data: { "url.path": path, "url.query": query } },
      },
      breadcrumbs: [{ category: "fetch", data: { url: connections } }],
    });
    Sentry.captureEvent({
      type: "transaction",
      transaction: "GET /api/fixture",
      start_timestamp: 1,
      timestamp: 2,
      contexts: { trace: span },
      spans: [
        {
          ...span,
          start_timestamp: 1,
          timestamp: 2,
          op: "http.client",
          description: `GET ${connections}`,
          data: {
            "http.url": connections,
            "http.query": `authEventId=${event}`,
          },
        },
      ],
    });
    await Sentry.flush(1000);

    const delivered = JSON.stringify(envelopes);
    expect(delivered).toContain(path);
    expect(delivered).toContain("https://api.xero.com/connections");

    for (const secret of [code, state, event]) {
      expect(delivered).not.toContain(secret);
    }
  });

  it.each([
    ["live", "https://quickbooks.api.intuit.com"],
    ["test", "https://sandbox-quickbooks.api.intuit.com"],
  ])(
    "takes the company ID out of every address of a %s QuickBooks company (AL-1047)",
    async (_label, origin) => {
      const company = String(
        9_130_350_000_000_000 + Math.floor(Math.random() * 1e9),
      );

      const addresses = [
        `${origin}/v3/company/${company}/companyinfo/${company}`,
        `${origin}/v3/company/${company}/preferences`,
      ].flatMap((address) => [
        address,
        encodeURIComponent(address),
        encodeURIComponent(encodeURIComponent(address)),
      ]);

      const crumbs = addresses.map((url) => ({
        type: "http",
        category: "fetch",
        data: { method: "GET", url, status_code: 503 },
      }));

      const span = { trace_id: "0".repeat(32), span_id: "0".repeat(16) };

      Sentry.captureEvent({
        message: `local company fixture ${addresses.join(" ")}`,
        breadcrumbs: crumbs,
      });
      Sentry.captureEvent({
        type: "transaction",
        transaction: "GET /api/fixture",
        start_timestamp: 1,
        timestamp: 2,
        contexts: { trace: span },
        breadcrumbs: crumbs,
        spans: addresses.map((url) => ({
          ...span,
          start_timestamp: 1,
          timestamp: 2,
          op: "http.client",
          description: `GET ${url}`,
          data: {
            "http.url": url,
            "url.full": url,
            "url.path": url.slice(url.indexOf("v3") - 1),
          },
        })),
      });
      Sentry.captureRequestError(
        new Error(`local company fixture ${addresses[0]}`),
        { method: "GET", path: "/reports", headers: {} },
        { routerKind: "App Router", routePath: "/reports", routeType: "route" },
      );
      await Sentry.flush(1000);

      const delivered = JSON.stringify(envelopes);
      expect(delivered).toContain('"type":"transaction"');
      expect(delivered).toContain(
        `${origin}/v3/company/[Filtered]/companyinfo/[Filtered]`,
      );
      expect(delivered).toContain(
        `${origin}/v3/company/[Filtered]/preferences`,
      );
      expect(delivered).not.toContain(company);
    },
  );

  it("keeps a code and a state in the address of any other page", async () => {
    Sentry.captureEvent({
      message: "local list fixture",
      sdkProcessingMetadata: {
        normalizedRequest: {
          method: "GET",
          url: "https://core.example.test/reports?state=open&code=fall",
          query_string: "state=open&code=fall",
          headers: {},
        },
      },
    });
    await Sentry.flush(1000);

    expect(JSON.stringify(envelopes)).toContain("state=open&code=fall");
  });

  it("filters the name and the size of an import file, and a word searched in its rows, on both capture paths (AL-2557)", async () => {
    const fileName = `Families ${randomUUID()}.csv`;
    const fileSize = "7340961527409";
    const searched = `Reyes ${randomUUID()}`;

    const headers = {
      "x-import-file-name": encodeURIComponent(fileName),
      "x-import-file-size": fileSize,
      "x-import-search": encodeURIComponent(searched),
      "content-type": "application/octet-stream",
    };

    const request = await captureRequest(headers);

    expect(request?.headers).toEqual({
      "x-import-file-name": "[Filtered]",
      "x-import-file-size": "[Filtered]",
      "x-import-search": "[Filtered]",
      "content-type": "application/octet-stream",
    });

    Sentry.captureRequestError(
      new Error("local import upload fixture"),
      {
        method: "POST",
        path: "/api/admin/data-tools/imports/1/file",
        headers,
      },
      {
        routerKind: "App Router",
        routePath: "/api/admin/data-tools/imports/[importId]/file",
        routeType: "route",
      },
    );
    await Sentry.flush(1000);

    const serialized = JSON.stringify(envelopes);
    expect(serialized).toContain("application/octet-stream");
    expect(serialized).not.toContain(encodeURIComponent(fileName));
    expect(serialized).not.toContain(fileSize);
  });

  it("filters x-asym-front-* headers so stamps never reach Sentry error events", async () => {
    const request = await captureRequest({
      "x-asym-front-stamp": stampSecret,
      "x-asym-front-origin": "https://one.example.test",
      "x-asym-front-custom": stampSecret,
      "content-type": "application/json",
    });

    expect(request?.headers).toEqual({
      "x-asym-front-stamp": "[Filtered]",
      "x-asym-front-origin": "[Filtered]",
      "x-asym-front-custom": "[Filtered]",
      "content-type": "application/json",
    });
    expect(JSON.stringify(envelopes)).not.toContain(stampSecret);

    envelopes.length = 0;
    Sentry.captureRequestError(
      new Error("local front-stamp privacy fixture"),
      {
        method: "POST",
        path: "/admin/api/admin/funds",
        headers: {
          "x-asym-front-stamp": stampSecret,
          "X-Asym-Front-Origin": "https://one.example.test",
          "content-type": "application/json",
        },
      },
      {
        routerKind: "App Router",
        routePath: "/api/admin/funds",
        routeType: "route",
      },
    );
    await Sentry.flush(1000);

    const serialized = JSON.stringify(envelopes);
    expect(serialized).not.toContain(stampSecret);
    expect(serialized).toContain("application/json");
    expect(fetch).not.toHaveBeenCalled();
  });
});
