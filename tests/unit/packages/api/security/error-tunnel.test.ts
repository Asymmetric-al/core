import type { MockInstance } from "vitest";
import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as adminRoute from "../../../../../apps/admin/app/api/monitoring/route";
import * as donorRoute from "../../../../../apps/donor/app/api/monitoring/route";
import * as missionaryRoute from "../../../../../apps/missionary/app/api/monitoring/route";
import {
  createErrorTunnel,
  ERROR_TUNNEL_MAX_BYTES,
} from "../../../../../packages/api/src/security/error-tunnel";
import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
} from "../../../../../packages/auth/front";
import { stubSupabasePublicEnv } from "../../../helpers/supabase-public-env";

const KEY = "0123456789abcdef0123456789abcdef";
const DSN = `https://${KEY}@o4500000000000000.ingest.us.sentry.io/4500000000000001`;
const ENDPOINT = `https://o4500000000000000.ingest.us.sentry.io/api/4500000000000001/envelope/?sentry_version=7&sentry_key=${KEY}`;
const SITE = "https://give.example.org";

const METHODS = [
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
] satisfies (keyof ReturnType<typeof createErrorTunnel>)[];

interface Upstream {
  calls: { url: string; init: RequestInit }[];
  answer: () => Response | Promise<Response>;
}

const upstream = vi.hoisted((): Upstream => ({
  calls: [],
  answer: () => new Response('{"id":"x"}', { status: 200 }),
}));

type NameState = "admitted" | "ready" | "gone" | "unavailable";

interface NameLookup {
  state: Record<string, NameState>;
  asked: { fn: string; host: string; path?: string | null }[];
}

const names = vi.hoisted((): NameLookup => ({
  state: {},
  asked: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Tunnel tests must record name and public-path admission separately from the outbound envelope, whose exact destination and request count are asserted.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (
      fn: string,
      args: { p_host: string; p_path?: string | null; p_label?: string },
    ) => ({
      abortSignal: async () => {
        if (args.p_label !== undefined) {
          names.asked.push({ fn, host: args.p_label });
          const state = names.state[args.p_label] ?? "gone";

          if (state === "unavailable") {
            return { data: null, error: { message: "lookup failed" } };
          }

          return {
            data:
              state === "gone"
                ? []
                : [
                    {
                      tenant_id: "00000000-0000-4000-8000-000000000001",
                      display_name: "Hope Mission",
                    },
                  ],
            error: null,
          };
        }

        names.asked.push(
          fn === "admit_public_request_v2"
            ? { fn, host: args.p_host, path: args.p_path }
            : { fn, host: args.p_host },
        );
        const state = names.state[args.p_host] ?? "gone";

        if (state === "unavailable") {
          return { data: null, error: { message: "lookup failed" } };
        }

        if (state === "gone") {
          return { data: [], error: null };
        }

        if (fn === "admit_public_request_v2") {
          return state === "admitted"
            ? {
                data: [
                  {
                    tenant_id: "00000000-0000-4000-8000-000000000001",
                    release_id: null,
                    listed: null,
                  },
                ],
                error: null,
              }
            : { data: [], error: null };
        }

        return {
          data: [
            {
              tenant_id: "00000000-0000-4000-8000-000000000001",
              site_id: "00000000-0000-4000-8000-000000000011",
              generation: 1,
              surfaces: ["website"],
              state: state === "admitted" ? "active" : "ready",
              is_home: false,
            },
          ],
          error: null,
        };
      },
    }),
  }),
}));

let log: MockInstance<typeof console.log>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv();

  names.state = { "give.example.org": "admitted" };
  names.asked.length = 0;
  upstream.calls.length = 0;
  upstream.answer = () => new Response('{"id":"x"}', { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      upstream.calls.push({ url: String(input), init });

      return await upstream.answer();
    }),
  );
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "");
  log = vi.spyOn(console, "log").mockReturnValue(undefined);
  warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
  error = vi.spyOn(console, "error").mockReturnValue(undefined);

  return restorePublicEnv;
});

afterEach(() => {
  assert.isEmpty(log.mock.calls);
  assert.isEmpty(warn.mock.calls);
  assert.isEmpty(error.mock.calls);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function envelope(header?: {
  dsn?: unknown;
  tunnel?: string;
  event_id?: string;
}): string {
  return [
    JSON.stringify({
      event_id: "9ec79c33ec9942ab8353589fcb2e04dc",
      sent_at: "2026-12-06T00:00:00.000Z",
      ...(header ?? { dsn: DSN }),
    }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({ message: "content policy proof" }),
  ].join("\n");
}

function post(
  body: BodyInit | null,
  headers?: Record<string, string>,
  url = `${SITE}/api/monitoring`,
  basePath = "",
) {
  return new NextRequest(url, {
    method: "POST",
    headers: headers ?? { origin: SITE },
    body,
    ...(basePath !== "" && { nextConfig: { basePath } }),
  });
}

async function expectEmpty(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  await expect(response.text()).resolves.toBe("");
}

const tunnel = createErrorTunnel("donor");

describe("the error tunnel forwards only to the configured project", () => {
  it("forwards the envelope unchanged to the configured key's project, with no header of the visitor's", async () => {
    const body = envelope();

    const response = await tunnel.POST(
      post(body, {
        origin: SITE,
        cookie: "__Host-asym-session=secret",
        authorization: "Bearer visitor-token",
        "x-forwarded-for": "203.0.113.9",
        "user-agent": "Proof/1.0",
        "content-type": "text/plain;charset=UTF-8",
      }),
    );

    await expectEmpty(response, 200);
    expect(upstream.calls).toHaveLength(1);
    const [call] = upstream.calls;
    assert.isDefined(call);
    const { url, init } = call;
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({
      "content-type": "application/x-sentry-envelope",
    });
    assert.instanceOf(init.body, Uint8Array);
    expect(new TextDecoder().decode(init.body)).toBe(body);
  });

  it("takes no destination from the request: not its query, its host or its headers", async () => {
    const response = await tunnel.POST(
      post(
        envelope({ dsn: DSN, tunnel: "https://elsewhere.example.test/" }),
        {
          origin: SITE,
          "x-sentry-host": "elsewhere.example.test",
          "x-forwarded-host": "elsewhere.example.test",
        },
        `${SITE}/api/monitoring?o=1&p=2&r=eu&dsn=${encodeURIComponent("https://k@elsewhere.example.test/3")}`,
      ),
    );

    await expectEmpty(response, 200);
    expect(upstream.calls.map((call) => call.url)).toEqual([ENDPOINT]);
  });

  it.each([
    ["another key", DSN.replace(KEY, "fedcba9876543210fedcba9876543210")],
    ["another host", DSN.replace("o4500000000000000", "o4500000000000999")],
    ["another project", DSN.replace(/\/\d+$/, "/4500000000000002")],
    ["another scheme", DSN.replace("https:", "http:")],
    ["a path before the project", DSN.replace(/\/(\d+)$/, "/x/$1")],
    ["no key at all", undefined],
    ["a key that is not a string", 42],
  ])(
    "refuses an envelope for %s with no body and forwards nothing",
    async (_label, dsn) => {
      const response = await tunnel.POST(post(envelope({ dsn })));
      await expectEmpty(response, 403);
      expect(upstream.calls).toEqual([]);
    },
  );

  it.each([
    ["an empty body", ""],
    ["a header that is not JSON", "not json\n{}"],
    ["a header that is a list", '["x"]\n{}'],
  ])("refuses %s with no body", async (_label, body) => {
    await expectEmpty(await tunnel.POST(post(body)), 400);
    expect(upstream.calls).toEqual([]);
  });

  it("answers 404 with no body when no key is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    await expectEmpty(await tunnel.POST(post(envelope())), 404);
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "not a key");
    await expectEmpty(await tunnel.POST(post(envelope())), 404);
    expect(upstream.calls).toEqual([]);
  });
});

describe("the error tunnel bounds the body", () => {
  it("refuses a declared length over the bound before it reads", async () => {
    const request = post(envelope(), {
      origin: SITE,
      "content-length": String(ERROR_TUNNEL_MAX_BYTES + 1),
    });

    await expectEmpty(await tunnel.POST(request), 413);
    expect(upstream.calls).toEqual([]);
  });

  it("refuses a streamed body that grows past the bound", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(120);
    let sent = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > ERROR_TUNNEL_MAX_BYTES) {
          controller.close();

          return;
        }

        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });

    const request = new NextRequest(`${SITE}/api/monitoring`, {
      method: "POST",
      headers: { origin: SITE },
      body: stream,
      duplex: "half",
    });

    await expectEmpty(await tunnel.POST(request), 413);
    expect(upstream.calls).toEqual([]);
  });

  it("forwards an envelope of exactly the bound", async () => {
    const head = envelope();
    const body = head + " ".repeat(ERROR_TUNNEL_MAX_BYTES - head.length);
    await expectEmpty(await tunnel.POST(post(body)), 200);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("the error tunnel admits its one method with evidence of the page's own origin", () => {
  it.each(METHODS.filter((method) => method !== "POST"))(
    "answers %s with 405, Allow: POST and no body",
    async (method) => {
      const handler = tunnel[method];

      const response = await handler(
        new NextRequest(`${SITE}/api/monitoring`, {
          method,
          headers: { origin: SITE },
        }),
      );

      await expectEmpty(response, 405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(upstream.calls).toEqual([]);
    },
  );

  it.each([
    ["another origin", { origin: "https://elsewhere.example.test" }],
    ["a look-alike origin", { origin: "https://give.example.org.evil.test" }],
    ["another scheme", { origin: "http://give.example.org" }],
    ["no evidence at all", {}],
    ["a bearer and no origin", { authorization: "Bearer any-token" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
    [
      "a null origin from another site",
      { origin: "null", "sec-fetch-site": "cross-site" },
    ],
    [
      "a referer from elsewhere",
      { referer: "https://elsewhere.example.test/" },
    ],
  ])("refuses %s with 403 and no body", async (_label, headers) => {
    await expectEmpty(await tunnel.POST(post(envelope(), headers)), 403);
    expect(upstream.calls).toEqual([]);
  });

  it.each([
    ["its own origin", { origin: SITE }],
    [
      "a null origin from the same origin",
      { origin: "null", "sec-fetch-site": "same-origin" },
    ],
    ["its own referer", { referer: `${SITE}/fund/a` }],
  ])("admits %s", async (_label, headers) => {
    await expectEmpty(await tunnel.POST(post(envelope(), headers)), 200);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("what the error tunnel answers from the project", () => {
  it("passes on a rate limit with its two headers and no body", async () => {
    upstream.answer = () =>
      new Response('{"detail":"slow down"}', {
        status: 429,
        headers: {
          "retry-after": "60",
          "x-sentry-rate-limits": "60:error:organization",
          "set-cookie": "upstream=1",
        },
      });
    const response = await tunnel.POST(post(envelope()));
    await expectEmpty(response, 429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("x-sentry-rate-limits")).toBe(
      "60:error:organization",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["a refusal", () => new Response("bad", { status: 400 })],
    ["a failure", () => new Response("down", { status: 503 })],
    [
      "no answer",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("answers %s with 502 and no body", async (_label, answer) => {
    upstream.answer = answer;
    await expectEmpty(await tunnel.POST(post(envelope())), 502);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("the donor tunnel on an organization's own donor address", () => {
  const OWN = "https://hope.donor.asymmetric.al";

  const send = async () =>
    await tunnel.POST(
      post(envelope(), { origin: OWN }, `${OWN}/api/monitoring`),
    );

  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  });

  it("forwards from an address that an organization holds", async () => {
    names.state = { hope: "admitted" };
    await expectEmpty(await send(), 200);
    expect(upstream.calls).toHaveLength(1);
    expect(names.asked).toEqual([
      { fn: "resolve_donor_account_name", host: "hope" },
    ]);
  });

  it.each(["gone", "unavailable"] as const)(
    "refuses an address whose lookup answers %s",
    async (state) => {
      names.state = { hope: state };
      await expectEmpty(await send(), 403);
      expect(upstream.calls).toEqual([]);
    },
  );

  it("refuses a deeper donor name while no zone is set, and asks nothing", async () => {
    for (const zone of [undefined, "donor.example.org"]) {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", zone);
      names.state = { hope: "admitted" };
      await expectEmpty(await send(), 403);
    }

    expect(upstream.calls).toEqual([]);
    expect(names.asked).toEqual([]);
  });

  it("asks nothing for the bare address", async () => {
    const bare = "https://donor.asymmetric.al";
    await expectEmpty(
      await tunnel.POST(
        post(envelope(), { origin: bare }, `${bare}/api/monitoring`),
      ),
      200,
    );
    expect(names.asked).toEqual([]);
  });
});

describe.each([
  ["off", ""],
  ["on", "1"],
])("the donor tunnel with routing %s", (_mode, routing) => {
  const CORE_DONOR = "https://give.asymmetric.al";

  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", routing);
  });

  it("forwards from a Core name with no name lookup", async () => {
    const response = await tunnel.POST(
      post(envelope(), { origin: CORE_DONOR }, `${CORE_DONOR}/api/monitoring`),
    );

    await expectEmpty(response, 200);
    expect(upstream.calls).toHaveLength(1);
    expect(names.asked).toEqual([]);
  });

  it.each([
    ["the website lookup", "", "resolve_verified_host", {}],
    [
      "the public release admission",
      "true",
      "admit_public_request_v2",
      { path: null },
    ],
  ])(
    "forwards from an admitted website name, asking %s about that name",
    async (_label, releases, fn, extra) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      await expectEmpty(await tunnel.POST(post(envelope())), 200);
      expect(upstream.calls).toHaveLength(1);
      expect(names.asked).toEqual([{ fn, host: "give.example.org", ...extra }]);
    },
  );

  it.each([
    ["a name the organization no longer holds", "gone", ""],
    ["a name that is not live yet", "ready", ""],
    ["a name whose lookup fails", "unavailable", ""],
    ["a name the organization no longer holds, by release", "gone", "true"],
    ["a name whose admission fails, by release", "unavailable", "true"],
  ] as const)(
    "refuses %s with 403, no body and nothing forwarded",
    async (_label, state, releases) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      names.state = { "give.example.org": state };
      await expectEmpty(await tunnel.POST(post(envelope())), 403);
      expect(upstream.calls).toEqual([]);
    },
  );

  it("asks no name about a request from another origin", async () => {
    await expectEmpty(
      await tunnel.POST(
        post(envelope(), { origin: "https://elsewhere.example.test" }),
      ),
      403,
    );
    expect(names.asked).toEqual([]);
    expect(upstream.calls).toEqual([]);
  });
});

describe("the error tunnel of a dashboard with routing on", () => {
  const FRONT = "https://one.asymmetric.al";
  const ADMIN = "https://admin-internal.asymmetric.al";
  let key: string;

  beforeEach(() => {
    resetFrontConfigLogForTests();
    key = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("FRONT_STAMP_KEY", key);
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
    vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
  });

  const admin = () => createErrorTunnel("admin");
  const MISSIONARY = "https://missionary-internal.asymmetric.al";
  const OPERATIONS = "https://ops.asymmetric.al";

  function fromFront(headers: Record<string, string>) {
    return post(envelope(), headers, `${ADMIN}/admin/api/monitoring`, "/admin");
  }

  it("admits the front's own origin when the front stamped the request", async () => {
    const stamp = await signFrontStamp(FRONT, "/admin", key);

    const response = await admin().POST(
      fromFront({
        origin: FRONT,
        [FRONT_ORIGIN_HEADER]: FRONT,
        [FRONT_STAMP_HEADER]: stamp,
      }),
    );

    await expectEmpty(response, 200);
    expect(upstream.calls.map((call) => call.url)).toEqual([ENDPOINT]);
  });

  it("refuses the front's origin without a stamp, with a forged or another prefix's stamp, and another origin with a good stamp", async () => {
    const good = await signFrontStamp(FRONT, "/admin", key);
    const otherPrefix = await signFrontStamp(FRONT, "/missionary", key);

    const invalidHeaders: Record<string, string>[] = [
      { origin: FRONT },
      {
        origin: FRONT,
        [FRONT_ORIGIN_HEADER]: FRONT,
        [FRONT_STAMP_HEADER]: "v1.1.bad",
      },
      {
        origin: FRONT,
        [FRONT_ORIGIN_HEADER]: FRONT,
        [FRONT_STAMP_HEADER]: otherPrefix,
      },
      {
        origin: "https://elsewhere.example.test",
        [FRONT_ORIGIN_HEADER]: FRONT,
        [FRONT_STAMP_HEADER]: good,
      },
      {
        origin: ADMIN,
        [FRONT_ORIGIN_HEADER]: FRONT,
        [FRONT_STAMP_HEADER]: "v1.1.bad",
      },
    ];

    for (const headers of invalidHeaders) {
      await expectEmpty(await admin().POST(fromFront(headers)), 403);
    }

    expect(upstream.calls).toEqual([]);
  });

  it("admits the front's origin when the front speaks HTTPS and the dashboard is reached over HTTP", async () => {
    const stamp = await signFrontStamp(FRONT, "/admin", key);

    const headers = {
      origin: FRONT,
      [FRONT_ORIGIN_HEADER]: FRONT,
      [FRONT_STAMP_HEADER]: stamp,
    };

    const overHttp = "http://admin-internal.asymmetric.al/admin/api/monitoring";
    await expectEmpty(
      await admin().POST(post(envelope(), headers, overHttp, "/admin")),
      200,
    );
    await expectEmpty(
      await admin().POST(
        post(
          envelope(),
          { ...headers, origin: "http://one.asymmetric.al" },
          overHttp,
          "/admin",
        ),
      ),
      403,
    );
    expect(upstream.calls.map((call) => call.url)).toEqual([ENDPOINT]);
  });

  it.each([
    ["admin", ADMIN, "/admin"],
    ["missionary", MISSIONARY, "/missionary"],
  ] as const)(
    "refuses an unstamped request on the %s dashboard's own name with 403 and nothing forwarded",
    async (app, host, base) => {
      vi.stubEnv("CORE_APP_BASE_PATH", base);

      const response = await createErrorTunnel(app).POST(
        post(
          envelope(),
          { origin: host, host: new URL(host).host },
          `${host}${base}/api/monitoring`,
          base,
        ),
      );

      await expectEmpty(response, 403);
      expect(upstream.calls).toEqual([]);
    },
  );

  function onOperationsName(base: string, headers?: Record<string, string>) {
    return post(
      envelope(),
      { host: "ops.asymmetric.al", ...(headers ?? { origin: OPERATIONS }) },
      `${OPERATIONS}${base}/api/monitoring`,
      base,
    );
  }

  it("admits an unstamped request on an operations name from that name's own page, on admin only", async () => {
    await expectEmpty(await admin().POST(onOperationsName("/admin")), 200);
    expect(upstream.calls).toHaveLength(1);
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    await expectEmpty(
      await createErrorTunnel("missionary").POST(
        onOperationsName("/missionary"),
      ),
      403,
    );
    expect(upstream.calls).toHaveLength(1);
  });

  it("refuses an operations name with another origin, or with a front header, and a name that is not one", async () => {
    for (const request of [
      onOperationsName("/admin", { origin: "https://elsewhere.example.test" }),
      onOperationsName("/admin", {
        origin: OPERATIONS,
        [FRONT_ORIGIN_HEADER]: OPERATIONS,
      }),
      post(
        envelope(),
        { host: "ops2.asymmetric.al", origin: "https://ops2.asymmetric.al" },
        "https://ops2.asymmetric.al/admin/api/monitoring",
        "/admin",
      ),
    ]) {
      await expectEmpty(await admin().POST(request), 403);
    }

    expect(upstream.calls).toEqual([]);
  });
});

describe("each app's tunnel route", () => {
  it.each([
    ["admin", adminRoute],
    ["donor", donorRoute],
    ["missionary", missionaryRoute],
  ] as const)(
    "%s exports every method and forwards from its own origin",
    async (_app, route) => {
      expect(Object.keys(route).sort()).toEqual(METHODS);
      await expectEmpty(await route.POST(post(envelope())), 200);
      await expectEmpty(
        await route.GET(new NextRequest(`${SITE}/api/monitoring`)),
        405,
      );
    },
  );
});
