import { allowUnitLoopback } from "../../../setup/unit-network.mjs";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  CATCH_ALL_SEGMENT,
  DYNAMIC_SEGMENT,
  UNASKABLE,
  probeRoutes,
  releaseRoutes,
  routeVerdict,
  routesFromFiles,
} from "../../../../scripts/release/route-probe.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const FIXTURES = path.join(ROOT, "tests/fixtures/release");
const APPS = ["admin", "donor", "missionary"] as const;

interface ProbedRoute {
  app: string;
  path: string;
  file: string;
}

interface ProbeFailure {
  path: string;
  status: number | null;
  reason: string;
}

function isProbedRoute(value: unknown): value is ProbedRoute {
  return (
    typeof value === "object" &&
    value !== null &&
    "app" in value &&
    typeof value.app === "string" &&
    "path" in value &&
    typeof value.path === "string" &&
    "file" in value &&
    typeof value.file === "string"
  );
}

function isProbeFailure(value: unknown): value is ProbeFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    typeof value.path === "string" &&
    "status" in value &&
    (value.status === null || typeof value.status === "number") &&
    "reason" in value &&
    typeof value.reason === "string"
  );
}

function isAddressInfo(
  address: AddressInfo | string | null,
): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

function fixtureTree(files: string[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "route-probe-tree-"));

  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "export const GET = () => null;\n");
  }

  return root;
}

type SweepAnswer = { status: number; app: string; path: string };

function sweepAnswers(): SweepAnswer[] {
  const text = readFileSync(
    path.join(FIXTURES, "route-sweep-release9.txt"),
    "utf-8",
  );

  return text
    .slice(text.indexOf("\nall:\n") + 6)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, app, route] = line.split(" | ");
      assert.isDefined(app, line);
      assert.isDefined(route, line);

      return { status: Number(status), app, path: route };
    });
}

describe("AL-2671 route probe: the route list comes from the commit being released", () => {
  it("lists every route handler under an app's app/ with route groups and slots dropped, a dynamic segment filled and a catch-all given one segment", () => {
    const root = fixtureTree([
      "apps/donor/app/route.ts",
      "apps/donor/app/api/health/route.ts",
      "apps/donor/app/(dashboard)/api/donations/route.ts",
      "apps/donor/app/api/posts/[id]/like/route.ts",
      "apps/donor/app/api/[...slug]/route.ts",
      "apps/donor/app/web/[[...segments]]/route.js",
      "apps/donor/app/@modal/api/pane/route.ts",
      "apps/donor/app/_private/api/hidden/route.ts",
      "apps/donor/app/api/health/page.tsx",
      "apps/donor/app/api/notes/route.test.ts",
      "apps/admin/app/api/other/route.ts",
    ]);

    try {
      expect(releaseRoutes("donor", { root })).toEqual([
        { app: "donor", path: "/", file: "apps/donor/app/route.ts" },
        {
          app: "donor",
          path: "/api/donations",
          file: "apps/donor/app/(dashboard)/api/donations/route.ts",
        },
        {
          app: "donor",
          path: "/api/health",
          file: "apps/donor/app/api/health/route.ts",
        },
        {
          app: "donor",
          path: "/api/pane",
          file: "apps/donor/app/@modal/api/pane/route.ts",
        },
        {
          app: "donor",
          path: `/api/posts/${DYNAMIC_SEGMENT}/like`,
          file: "apps/donor/app/api/posts/[id]/like/route.ts",
        },
        {
          app: "donor",
          path: `/api/${CATCH_ALL_SEGMENT}`,
          file: "apps/donor/app/api/[...slug]/route.ts",
        },
        {
          app: "donor",
          path: `/web/${CATCH_ALL_SEGMENT}`,
          file: "apps/donor/app/web/[[...segments]]/route.js",
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("derives from release 9's route files exactly the 230 routes the sweep of production asked", () => {
    const files = readFileSync(
      path.join(FIXTURES, "release9-route-files.txt"),
      "utf-8",
    )
      .split("\n")
      .filter(Boolean);

    const derived = routesFromFiles(files).map(
      (route: { app: string; path: string }) => `${route.app} ${route.path}`,
    );

    const swept = sweepAnswers().map(
      ({ app, path: route }) => `${app} ${route}`,
    );

    expect(derived).toHaveLength(230);
    expect([...derived].sort()).toEqual([...swept].sort());
  });

  it("lists every route file of the three apps in this checkout, and names no route it cannot ask", () => {
    const listed = APPS.flatMap((app) => {
      const routes = releaseRoutes(app);
      assert(routes.every(isProbedRoute), app);

      return routes;
    });

    const tracked = spawnSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "--", "apps"],
      { cwd: ROOT, encoding: "utf-8" },
    )
      .stdout.split("\n")
      .filter(
        (file) =>
          /^apps\/(admin|donor|missionary)\/app\/(.*\/)?route\.(ts|tsx|js|jsx|mjs)$/.test(
            file,
          ) && existsSync(path.join(ROOT, file)),
      );

    expect(tracked.length).toBeGreaterThanOrEqual(230);
    expect(listed.map((route) => route.file).sort()).toEqual(tracked.sort());
    expect(UNASKABLE).toEqual({});
    expect(Object.isFrozen(UNASKABLE)).toBe(true);
  });
});

describe("AL-2671 route probe: what counts as a failure", () => {
  const json = "application/json; charset=utf-8";

  it("takes every answer below 500 as an answer, a redirect included", () => {
    for (const status of [
      200, 204, 301, 307, 308, 400, 401, 403, 404, 405, 409, 429,
    ]) {
      expect(
        routeVerdict({
          vercelError: undefined,
          status,
          contentType: null,
          body: "",
        }),
        String(status),
      ).toBeNull();
    }
  });

  it("fails no answer, every 500, 501, 502 and 504 whatever its body, and a 503 that is empty, not the route's own JSON, or Vercel's own", () => {
    expect(
      routeVerdict({
        body: undefined,
        contentType: undefined,
        vercelError: undefined,
        status: null,
      }),
    ).toMatch(/no answer/);

    for (const status of [500, 501, 502, 504, 599]) {
      expect(
        routeVerdict({
          vercelError: undefined,
          status,
          contentType: null,
          body: "",
        }),
        String(status),
      ).toMatch(/empty/);
      expect(
        routeVerdict({
          vercelError: undefined,
          status,
          contentType: json,
          body: '{"error":"Internal error"}',
        }),
        String(status),
      ).not.toBeNull();
    }

    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: null,
        body: "",
      }),
    ).toMatch(/empty/);
    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: "text/html",
        body: "<html>down</html>",
      }),
    ).toMatch(/not the route's own/);
    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: json,
        body: "not json",
      }),
    ).toMatch(/not the route's own/);
    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: json,
        body: "[1]",
      }),
    ).toMatch(/not the route's own/);
    expect(
      routeVerdict({
        status: 503,
        contentType: json,
        body: '{"error":"down"}',
        vercelError: "DEPLOYMENT_PAUSED",
      }),
    ).toMatch(/not the route's own/);
  });

  it("takes a 503 whose body is the route's own JSON object as the route's answer (giving off, a webhook not configured, a database behind)", () => {
    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: json,
        body: '{"error":"giving_unavailable"}',
      }),
    ).toBeNull();
    expect(
      routeVerdict({
        vercelError: undefined,
        status: 503,
        contentType: json,
        body: '{"status":"behind"}',
      }),
    ).toBeNull();
  });
});

describe("AL-2671 route probe: it only asks", () => {
  const routes = [
    { app: "donor", path: "/api/a", file: "apps/donor/app/api/a/route.ts" },
    { app: "donor", path: "/api/b", file: "apps/donor/app/api/b/route.ts" },
    { app: "donor", path: "/api/c", file: "apps/donor/app/api/c/route.ts" },
  ];

  it("asks each route once with a bodiless GET on the staged deployment, under its prefix, with the protection header, following no redirect and within a timeout", async () => {
    const request = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(null, { status: 401 }),
    );

    const result = await probeRoutes({
      url: "https://donor-1.vercel.app",
      routes,
      pathPrefix: "/donor-prefix",
      bypassSecret: "bypass",
      request,
    });

    expect(result).toEqual({ asked: 3, failures: [] });
    expect(request).toHaveBeenCalledTimes(3);

    for (const [input, init] of request.mock.calls) {
      assert.instanceOf(input, URL);
      expect(input.href).toMatch(
        /^https:\/\/donor-1\.vercel\.app\/donor-prefix\/api\/[abc]$/,
      );
      assert.isDefined(init, input.href);
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers).toEqual({ "x-vercel-protection-bypass": "bypass" });
    }
  });

  it("keeps at most the bound of requests in flight", async () => {
    let inFlight = 0;
    let most = 0;

    const many = Array.from({ length: 20 }, (_, index) => ({
      app: "admin",
      path: `/api/r${index}`,
      file: `apps/admin/app/api/r${index}/route.ts`,
    }));

    const request = vi.fn(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
      inFlight -= 1;

      return new Response(null, { status: 405 });
    });

    const result = await probeRoutes({
      bypassSecret: undefined,
      url: "https://admin-1.vercel.app",
      routes: many,
      request,
      concurrency: 4,
    });

    expect(result.failures).toEqual([]);
    expect(most).toBe(4);
  });

  it("asks again once after a network failure, never after an answer, and names each failing route with its status", async () => {
    const seen: Record<string, number> = {};

    const request = vi.fn(async (input: URL | RequestInfo) => {
      assert.instanceOf(input, URL);
      const route = input.pathname;
      seen[route] = (seen[route] ?? 0) + 1;

      if (route === "/api/a" && seen[route] === 1) {
        throw new TypeError("fetch failed");
      }

      if (route === "/api/b") {
        throw new TypeError("fetch failed");
      }

      return new Response(null, { status: 500 });
    });

    const result = await probeRoutes({
      bypassSecret: undefined,
      url: "https://donor-1.vercel.app",
      routes,
      request,
    });

    expect(seen).toEqual({ "/api/a": 2, "/api/b": 2, "/api/c": 1 });
    expect(result.failures).toEqual([
      { path: "/api/a", status: 500, reason: "HTTP 500 with an empty body" },
      { path: "/api/b", status: null, reason: "no answer" },
      { path: "/api/c", status: 500, reason: "HTTP 500 with an empty body" },
    ]);
  });
});

describe("AL-2671 route probe: release 9 is stopped, develop passes (a server answering as production answered)", () => {
  let server: Server;
  let origin = "";
  const answers = new Map<string, number>();
  const posts = new Set<string>();

  const statusFor = (release: string | string[] | undefined, key: string) => {
    const answer = answers.get(key);

    if (release === "9") {
      return answer ?? 404;
    }

    if (posts.has(key) || answer === undefined) {
      return 401;
    }

    return answer;
  };

  beforeAll(async () => {
    for (const { status, app, path: route } of sweepAnswers()) {
      answers.set(`${app} ${route}`, status);

      if (status === 500) {
        posts.add(`${app} ${route}`);
      }
    }

    server = createServer((incoming, outgoing) => {
      const [, app, ...rest] = (incoming.url ?? "/").split("/");
      const key = `${app} /${rest.join("/")}`;

      const status = statusFor(incoming.headers["x-release"], key);

      if (status === 500) {
        outgoing.writeHead(500).end();

        return;
      }

      if (status === 307) {
        outgoing.writeHead(307, { location: "/login" }).end();

        return;
      }

      outgoing
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify({ error: "fixture" }));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert(isAddressInfo(address), "the fixture server listens on a port");
    origin = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(() => {
    allowUnitLoopback(origin);
  });

  afterAll(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  const askAs = (
    release: "9" | "develop",
    app: string,
    routes: ProbedRoute[],
  ) =>
    probeRoutes({
      bypassSecret: undefined,
      url: origin,
      routes,
      pathPrefix: `/${app}`,
      request: (input: URL | RequestInfo, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set("x-release", release);

        return fetch(input, { ...init, headers });
      },
    });

  it("stops release 9's commit with exactly the thirteen routes that answered an empty 500 on production", async () => {
    const files = readFileSync(
      path.join(FIXTURES, "release9-route-files.txt"),
      "utf-8",
    )
      .split("\n")
      .filter(Boolean);

    const failed: string[] = [];

    for (const app of APPS) {
      const routes = routesFromFiles(files, app);
      assert(routes.every(isProbedRoute), app);
      const result = await askAs("9", app, routes);
      assert(result.failures.every(isProbeFailure), app);

      for (const failure of result.failures) {
        expect(failure.reason).toBe("HTTP 500 with an empty body");
        failed.push(`${app} ${failure.path}`);
      }
    }

    expect(failed.sort()).toEqual([...posts].sort());
    expect(failed).toHaveLength(13);
  });

  it("passes this checkout's routes once the posts routes answer as the hotfix made them answer on hosting", async () => {
    for (const app of APPS) {
      const routes = releaseRoutes(app);
      assert(routes.every(isProbedRoute), app);
      const result = await askAs("develop", app, routes);
      expect(routes.length, app).toBeGreaterThan(0);
      expect(result.asked, app).toBe(routes.length);
      expect(result.failures, app).toEqual([]);
    }
  });
});

describe("AL-2671 route probe fix round: the protection value, the budget and the answers that are asked again", () => {
  const route = (routePath: string) => ({
    app: "donor",
    path: routePath,
    file: `apps/donor/app${routePath}/route.ts`,
  });

  it("sends nothing to an address that resolves outside the deployment's origin, and names it as a failure (R1)", async () => {
    const request = vi.fn(async () => new Response(null, { status: 401 }));

    const result = await probeRoutes({
      url: "https://donor-1.vercel.app",
      routes: [route("/api/health")],
      pathPrefix: "@evil.example",
      bypassSecret: "bypass",
      request,
    });

    expect(request).not.toHaveBeenCalled();
    expect(result.failures).toEqual([
      {
        path: "/api/health",
        status: null,
        reason: "resolves outside the deployment's origin; nothing was sent",
      },
    ]);
  });

  it("keeps every request on the deployment's own origin, a doubled or reversed slash included (R1)", async () => {
    const request = vi.fn(
      async (_input: URL | RequestInfo) => new Response(null, { status: 401 }),
    );

    await probeRoutes({
      url: "https://donor-1.vercel.app",
      routes: [route("/api/health"), route("/\\evil.example")],
      pathPrefix: "/",
      bypassSecret: "bypass",
      request,
    });
    expect(request).toHaveBeenCalledTimes(2);

    for (const [input] of request.mock.calls) {
      assert.instanceOf(input, URL);
      expect(input.origin).toBe("https://donor-1.vercel.app");
    }
  });

  it("refuses to send the protection value over anything but https, and still asks a plain local server without one (R1)", async () => {
    const request = vi.fn(async () => new Response(null, { status: 401 }));
    await expect(
      probeRoutes({
        url: "http://donor-dev.vercel.app",
        routes: [route("/api/health")],
        bypassSecret: "bypass",
        request,
      }),
    ).rejects.toThrow(/only over https/);
    expect(request).not.toHaveBeenCalled();
    await expect(
      probeRoutes({
        bypassSecret: undefined,
        url: "http://127.0.0.1:9",
        routes: [route("/api/health")],
        request,
      }),
    ).resolves.toEqual({ asked: 1, failures: [] });
  });

  it("refuses two route files that would be asked on one path, naming both (R4)", () => {
    expect(() => {
      routesFromFiles([
        "apps/donor/app/api/x/route.ts",
        "apps/donor/app/api/[...slug]/route.ts",
      ]);
    }).toThrow(
      /apps\/donor\/app\/api\/x\/route\.ts.*apps\/donor\/app\/api\/\[\.\.\.slug\]\/route\.ts|apps\/donor\/app\/api\/\[\.\.\.slug\]\/route\.ts.*apps\/donor\/app\/api\/x\/route\.ts/,
    );
  });

  it("reports the routes left when the time budget is spent as not asked, and fails (R5)", async () => {
    const request = vi.fn(async () => new Response(null, { status: 401 }));

    const result = await probeRoutes({
      bypassSecret: undefined,
      url: "https://donor-1.vercel.app",
      routes: [route("/api/a"), route("/api/b")],
      request,
      deadline: Date.now() - 1,
    });

    expect(request).not.toHaveBeenCalled();
    expect(result.failures).toEqual([
      {
        path: "/api/a",
        status: null,
        reason: "was not asked: the probe's time budget was spent",
      },
      {
        path: "/api/b",
        status: null,
        reason: "was not asked: the probe's time budget was spent",
      },
    ]);
  });

  it("takes a status outside 100 to 599 as no answer (R7)", () => {
    for (const status of [0, 99, 600, 999]) {
      expect(
        routeVerdict({
          body: undefined,
          contentType: undefined,
          vercelError: undefined,
          status,
        }),
        String(status),
      ).toBe("no answer");
    }
  });

  it("judges a route's own 503 JSON whatever its length, and asks a 502, a 504 or a 503 that is not the route's own once more before it fails (R7)", async () => {
    const long = JSON.stringify({
      error: "giving_unavailable",
      detail: "x".repeat(6000),
    });

    const seen: Record<string, number> = {};

    const request = vi.fn(async (input: URL | RequestInfo) => {
      assert.instanceOf(input, URL);
      const name = input.pathname;
      seen[name] = (seen[name] ?? 0) + 1;

      if (name === "/api/long") {
        return new Response(long, {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }

      if (name === "/api/cold" && seen[name] === 1) {
        return new Response(null, { status: 502 });
      }

      if (name === "/api/gateway") {
        return new Response(null, { status: 504 });
      }

      return new Response(null, { status: 401 });
    });

    const result = await probeRoutes({
      bypassSecret: undefined,
      url: "https://donor-1.vercel.app",
      routes: [route("/api/long"), route("/api/cold"), route("/api/gateway")],
      request,
    });

    expect(seen).toEqual({ "/api/long": 1, "/api/cold": 2, "/api/gateway": 2 });
    expect(result.failures).toEqual([
      {
        path: "/api/gateway",
        status: 504,
        reason: "HTTP 504 with an empty body",
      },
    ]);
  });
});

describe("AL-2671 route probe bot fixes: a route tree it cannot read stops the probe, naming the directory (T1)", () => {
  const roots: string[] = [];

  const fresh = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "route-probe-unread-"));
    roots.push(root);

    return root;
  };

  afterAll(() => {
    for (const root of roots) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops when the app's directory is missing", () => {
    expect(() => {
      releaseRoutes("admin", { root: fresh() });
    }).toThrow(/could not read apps\/admin\/app \(ENOENT\)/);
  });

  it("stops when the app's route tree is a file", () => {
    const root = fresh();
    mkdirSync(path.join(root, "apps/donor"), { recursive: true });
    writeFileSync(path.join(root, "apps/donor/app"), "");
    expect(() => {
      releaseRoutes("donor", { root });
    }).toThrow(/could not read apps\/donor\/app \(ENOTDIR\)/);
  });

  it("answers no route, and no error, for a directory it read that holds no handler", () => {
    const root = fresh();
    mkdirSync(path.join(root, "apps/missionary/app/(group)"), {
      recursive: true,
    });
    writeFileSync(path.join(root, "apps/missionary/app/(group)/page.tsx"), "");
    expect(releaseRoutes("missionary", { root })).toEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "stops when a subdirectory cannot be read",
    () => {
      const root = fresh();
      const locked = path.join(root, "apps/admin/app/api/locked");
      mkdirSync(locked, { recursive: true });
      chmodSync(locked, 0o000);

      try {
        expect(() => {
          releaseRoutes("admin", { root });
        }).toThrow(/could not read apps\/admin\/app\/api\/locked \(EACCES\)/);
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );
});
