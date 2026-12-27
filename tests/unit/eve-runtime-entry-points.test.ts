import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defined } from "../../packages/api/tests/fixtures/defined";

const RUNTIME = fileURLToPath(
  new URL("../../packages/eve-runtime", import.meta.url),
);

const FRAMEWORK = path.join(RUNTIME, "node_modules/eve/dist/src");
const SUPABASE = "http://127.0.0.1:54321";
const OPERATIONS_HOST = "operations.example.test";
const TENANT = "00000000-0000-4000-8000-0000000e2910";
const USER = "00000000-0000-4000-8000-0000000a2910";
const SESSION = "session-of-another-person";
const WEBHOOK_SECRET = "eve-entry-points";
const WRONG_SIGNATURE = "0".repeat(64);

const MESSAGE = JSON.stringify({
  message: "Explain this page",
  continuationToken: `eve:${SESSION}`,
});

const anyFunction = z.function({
  input: z.array(z.unknown()),
  output: z.unknown(),
});

const httpRoute = z.object({
  transport: z.literal("http"),
  method: z.string(),
  path: z.string(),
  handler: z.function({
    input: [z.instanceof(Request), z.unknown()],
    output: z.unknown(),
  }),
});

const channelModule = z.object({
  default: z.object({ routes: z.array(httpRoute).min(1) }),
});

const discovered = z.object({
  diagnostics: z.array(z.unknown()),
  manifest: z.object({
    channels: z.array(z.looseObject({ logicalPath: z.string() })),
    connections: z.array(z.unknown()),
  }),
});

const disabledRoute = z.looseObject({ kind: z.literal("disabled") });

const sourceNames = (folder: string) =>
  readdirSync(path.join(RUNTIME, "agent", folder), { withFileTypes: true })
    .map((entry) => entry.name)
    .sort();

const moduleExports = z.record(z.string(), z.unknown());

const load = async (file: string) =>
  moduleExports.parse(await import(pathToFileURL(file).href));

const loadFramework = async (file: string, name: string) =>
  anyFunction.parse((await load(path.join(FRAMEWORK, file)))[name]);

const AGENT_ROOT = path.join(RUNTIME, "agent");

const discoverAgent = await loadFramework(
  "discover/discover-agent.js",
  "discoverAgent",
);

const AGENT = discovered.parse(
  await discoverAgent({ appRoot: RUNTIME, agentRoot: AGENT_ROOT }),
);

const CHANNEL_FILES = await Promise.all(
  AGENT.manifest.channels.map(async (source) => ({
    source,
    exports: await load(path.join(AGENT_ROOT, source.logicalPath)),
  })),
);

const CHANNELS = CHANNEL_FILES.flatMap(({ source, exports }) => {
  const channel = channelModule.safeParse(exports);

  return channel.success
    ? [
        {
          name: source.logicalPath.replaceAll(/^channels\/|\.ts$/gu, ""),
          routes: channel.data.default.routes,
        },
      ]
    : [];
});

const OTHER_CHANNEL_FILES = CHANNEL_FILES.flatMap(({ source, exports }) =>
  channelModule.safeParse(exports).success ? [] : [source],
);

const ROUTES = CHANNELS.flatMap(({ name, routes }) =>
  routes.map(
    (route) => [`${route.method} ${route.path}`, name, route] as const,
  ),
);

type Kind =
  | "signed out"
  | "donor"
  | "missionary"
  | "staff"
  | "administrator"
  | "operator";

type Caller = {
  name: string;
  kind: Kind;
  listed: boolean;
  aal: "aal1" | "aal2";
  assigned: boolean;
};

const person = (
  name: string,
  kind: Kind,
  aal: Caller["aal"],
  assigned = true,
): Caller => ({ name, kind, aal, assigned, listed: kind === "operator" });

const SIGNED_OUT = person("a signed-out visitor", "signed out", "aal1", false);

const REFUSED = [
  SIGNED_OUT,
  person("a donor", "donor", "aal2"),
  person("a missionary", "missionary", "aal2"),
  person("tenant staff", "staff", "aal2"),
  person("a tenant administrator, aal1", "administrator", "aal1"),
  person("a tenant administrator, aal2", "administrator", "aal2"),
  person("an operator with no assignment", "operator", "aal2", false),
  person("an operator with one factor", "operator", "aal1"),
];

const OPERATOR = person("an assigned operator, aal2", "operator", "aal2");

function assignmentsOf(caller: Caller) {
  if (!caller.assigned) {
    return [];
  }

  const outsideStaff = caller.kind === "donor" || caller.kind === "missionary";

  return [
    {
      id: "00000000-0000-4000-8000-0000000d2910",
      user_id: USER,
      tenant_id: TENANT,
      updated_at: "1",
      role: outsideStaff ? caller.kind : "staff",
      staff_role: outsideStaff ? null : "development",
      is_tenant_admin:
        caller.kind === "administrator" || caller.kind === "operator",
    },
  ];
}

const READS_OF_THE_CALLER = new Set([
  "/auth/v1/user",
  "/rest/v1/profiles",
  "/rest/v1/rpc/check_staff_session",
  "/rest/v1/rpc/current_user_assignments",
  "/rest/v1/rpc/platform_operator_session",
]);

const beyondTheGate: string[] = [];

function databaseFor(caller: Caller) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.origin !== SUPABASE || !READS_OF_THE_CALLER.has(url.pathname)) {
        beyondTheGate.push(`${request.method} ${url.pathname}`);
      }

      switch (url.pathname) {
        case "/auth/v1/user": {
          return Response.json({ id: USER, email: "caller@example.test" });
        }

        case "/rest/v1/profiles": {
          return Response.json({ id: "00000000-0000-4000-8000-0000000c2910" });
        }

        case "/rest/v1/rpc/current_user_assignments": {
          return Response.json(assignmentsOf(caller));
        }

        case "/rest/v1/rpc/check_staff_session": {
          return Response.json({
            state: "active",
            user_id: USER,
            session_id: "staff-session",
            proof: null,
          });
        }

        case "/rest/v1/rpc/platform_operator_session": {
          return caller.listed && caller.aal === "aal2"
            ? Response.json({ operator_id: USER })
            : Response.json(
                { code: "42501", message: "not a verified operator" },
                { status: 403 },
              );
        }

        default: {
          return Response.json({
            session_id: SESSION,
            tenant_id: TENANT,
            owner_actor_id: USER,
            owner_profile_id: "00000000-0000-4000-8000-0000000c2910",
            identity_mode: "admin",
            actor_role: "admin",
            initiator_type: "authenticated_admin",
            initiator_id: USER,
          });
        }
      }
    },
  );
}

const session = {
  id: SESSION,
  continuationToken: `eve:${SESSION}`,
  cancel: async () => ({ status: "accepted" }),
  getEventStream: async () =>
    new ReadableStream({ start: (controller) => controller.close() }),
};

const routeNamed = (name: string) =>
  defined(ROUTES.find(([candidate]) => candidate === name))[2];

async function call(
  route: z.infer<typeof httpRoute>,
  caller: Caller,
  signature = WRONG_SIGNATURE,
) {
  databaseFor(caller);

  const started = {
    send: vi.fn(async () => session),
    cancel: vi.fn(async () => ({ status: "accepted" })),
    receive: vi.fn(async () => session),
    getSession: vi.fn(() => session),
    waitUntil: vi.fn(),
  };

  const headers = new Headers({
    host: OPERATIONS_HOST,
    "content-type": "application/json",
    "x-github-event": "issue_comment",
    "x-github-delivery": "eve-entry-points",
    "x-hub-signature-256": `sha256=${signature}`,
  });

  if (caller.kind !== "signed out") {
    headers.set("authorization", "Bearer caller-session");
  }

  const response = z.instanceof(Response).parse(
    await route.handler(
      new Request(
        `https://${OPERATIONS_HOST}${route.path.replace(":sessionId", SESSION)}`,
        {
          method: route.method,
          headers,
          body: route.method === "GET" ? undefined : MESSAGE,
        },
      ),
      {
        ...started,
        params: route.path.includes(":sessionId") ? { sessionId: SESSION } : {},
        requestIp: null,
      },
    ),
  );

  return {
    response,
    started: Object.entries(started)
      .filter(([, step]) => step.mock.calls.length > 0)
      .map(([name]) => name),
  };
}

beforeEach(() => {
  beyondTheGate.length = 0;
  vi.stubEnv("OPERATIONS_NAMES", OPERATIONS_HOST);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", WEBHOOK_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("ADR-0241 / AL-2910: every channel endpoint of the Eve runtime", () => {
  it("serves exactly the routes of its channel files, the framework's home page and its health check, and no callback route", async () => {
    const handlers: { method?: string; route: string }[] = [];

    const compileChannel = await loadFramework(
      "compiler/normalize-channel.js",
      "compileChannelDefinition",
    );

    const switchedOff = await Promise.all(
      OTHER_CHANNEL_FILES.map(async (source) =>
        disabledRoute.parse(await compileChannel(AGENT_ROOT, source)),
      ),
    );

    const configureRoutes = await loadFramework(
      "internal/nitro/host/configure-nitro-routes.js",
      "configureProductionNitroRoutes",
    );

    await configureRoutes(
      {
        options: { buildDir: RUNTIME, handlers, virtual: {} },
        hooks: { hook: vi.fn() },
        routing: { sync: vi.fn() },
      },
      {
        compileResult: {
          manifest: {
            channels: [
              ...switchedOff,
              ...CHANNELS.flatMap(({ name, routes }) =>
                routes.map(({ method, path: urlPath }) => ({
                  kind: "channel",
                  name,
                  method,
                  urlPath,
                })),
              ),
            ],
            config: { name: "eve" },
          },
        },
      },
      "app",
    );

    const served = handlers.map(({ method, route }) => `${method} ${route}`);
    const own = ROUTES.map(([name]): string => name);

    expect(own.filter((name) => !served.includes(name))).toEqual([]);
    expect(served.filter((name) => !own.includes(name)).sort()).toEqual([
      "GET /",
      "GET /eve/v1/health",
      "HEAD /eve/v1/health",
    ]);

    const source = readFileSync(
      path.join(FRAMEWORK, "internal/nitro/host/configure-nitro-routes.js"),
      "utf-8",
    );

    expect(
      [...source.matchAll(/route:`([^`]+)`/gu)].map(([, route]) => route),
    ).toEqual(["/", "/.well-known/workflow/v1/flow"]);
  });

  it.each(
    ROUTES.flatMap(([name, , route]) =>
      REFUSED.map((caller) => [name, caller.name, route, caller] as const),
    ),
  )(
    "%s refuses %s, starts no session or job and reads nothing past the check",
    async (_name, _caller, route, caller) => {
      const { response, started } = await call(route, caller);
      expect([401, 403]).toContain(response.status);
      expect(started).toEqual([]);
      expect(beyondTheGate).toEqual([]);
    },
  );

  it.each(ROUTES.filter(([, channel]) => channel === "eve"))(
    "%s refuses an assigned operator with a second factor away from the operations host",
    async (_name, _channel, route) => {
      vi.stubEnv("OPERATIONS_NAMES", "another.example.test");
      const { response, started } = await call(route, OPERATOR);
      expect(response.status).toBe(403);
      expect(started).toEqual([]);
      expect(beyondTheGate).toEqual([]);
    },
  );

  it("starts a session for an assigned operator with a second factor, so the refusals above are the check's own", async () => {
    const { response, started } = await call(
      routeNamed("POST /eve/v1/session"),
      OPERATOR,
    );

    expect(response.status).toBeLessThan(300);
    expect(started).toContain("send");
  });

  it("reads a GitHub delivery only when it is signed with the app's secret, so the refusals above are the signature's own", async () => {
    const delivery = routeNamed("POST /eve/v1/github");

    const signature = createHmac("sha256", WEBHOOK_SECRET)
      .update(MESSAGE)
      .digest("hex");

    const signed = await call(delivery, SIGNED_OUT, signature);
    expect(signed.response.status).toBe(200);
    expect(signed.started).toEqual([]);
    const unsigned = await call(delivery, OPERATOR);
    expect(unsigned.response.status).toBe(401);
  });

  it("declares no connection, so nothing waits for the connection callback that is switched off", () => {
    expect(AGENT.diagnostics).toEqual([]);
    expect(AGENT.manifest.connections).toEqual([]);
  });

  it("lists the schedules, and the production build gives them a new random address in place of the framework's fixed one", async () => {
    expect(sourceNames("schedules")).toEqual([
      "engineering-health.ts",
      "launch-canary-watchdog.ts",
      "operator-notifications.ts",
    ]);

    const applyRoute = await loadFramework(
      "internal/nitro/host/cron-handler-route.js",
      "applyEveCronHandlerRoute",
    );

    const [first, second] = [1, 2].map(() => {
      const vercel = { cronHandlerRoute: "/_vercel/cron" };
      applyRoute({ options: { vercel } });

      return vercel.cronHandlerRoute;
    });

    expect(first).toMatch(/^\/eve\/v1\/cron\/[\w-]{43}$/u);
    expect(second).toMatch(/^\/eve\/v1\/cron\/[\w-]{43}$/u);
    expect(second).not.toBe(first);

    expect(
      readFileSync(
        path.join(FRAMEWORK, "internal/nitro/host/create-application-nitro.js"),
        "utf-8",
      ),
    ).toMatch(
      /applyEveCronHandlerRoute\((\w+)\),registerScheduleTaskHandlers\(\1,/u,
    );
  });
});
