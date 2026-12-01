import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  hostingLayout,
  loaderEnvironment,
  serverEntries,
} from "../../../scripts/verify/server-entries-load.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const GATE = path.join(ROOT, "scripts/verify/server-entries-load.mjs");

type Failure = { name: string; code: string | number | null; message: string };
type Outcome = { built: boolean; loaded: string[]; failures: Failure[] };

function isFailure(value: unknown): value is Failure {
  if (typeof value !== "object" || value === null) return false;
  const { name, code, message } = value as Record<string, unknown>;
  return (
    typeof name === "string" &&
    typeof message === "string" &&
    (code === null || typeof code === "string" || typeof code === "number")
  );
}

function outcomeOf(value: unknown): Outcome {
  if (typeof value === "object" && value !== null) {
    const { built, loaded, failures } = value as Record<string, unknown>;
    if (
      typeof built === "boolean" &&
      Array.isArray(loaded) &&
      loaded.every((name): name is string => typeof name === "string") &&
      Array.isArray(failures) &&
      failures.every(isFailure)
    )
      return { built, loaded, failures };
  }
  throw new Error(
    `the gate answered in an unexpected shape: ${JSON.stringify(value).slice(0, 300)}`,
  );
}

function lastJsonLine(stdout: string, stderr: string): unknown {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  expect(line, stderr).toMatch(/^[[{]/);
  return JSON.parse(line);
}

function loadUnderTheFlag(): Outcome {
  const run = spawnSync("bun", ["scripts/verify/server-entries-load.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_BINARY: process.execPath },
  });
  return outcomeOf(lastJsonLine(run.stdout, run.stderr));
}

function inBun(script: string, env: Record<string, string> = {}): unknown {
  const run = spawnSync("bun", ["-e", script], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GATE, NODE_BINARY: process.execPath, ...env },
  });
  return lastJsonLine(run.stdout, run.stderr);
}

const fixtures: string[] = [];
afterAll(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "server-entries-fixture-"));
  fixtures.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const LOAD_FIXTURE = `
const { loadServerEntries } = await import(process.env.GATE);
const outcome = await loadServerEntries({
  node: process.env.NODE_BINARY,
  root: process.env.FIXTURE,
  entries: JSON.parse(process.env.ENTRIES),
  externals: new Set(JSON.parse(process.env.EXTERNALS)),
});
process.stdout.write(JSON.stringify(outcome));
`;

const SUPPORT_HUB_WILDCARDS = [
  "@asym/api/admin/support-hub/reads/conversations",
  "@asym/api/admin/support-hub/reads/registry",
  "@asym/api/admin/support-hub/mutations/conversations",
  "@asym/api/admin/support-hub/mutations/registry",
  "@asym/api/admin/support-hub/mutations/run-macro",
];

const APP_ROUTES = [
  "apps/donor/app/api/graphql/route.ts",
  "apps/admin/app/(payload)/web-studio/api/[...slug]/route.ts",
  "apps/admin/app/api/admin/sites/route.ts",
  "apps/admin/app/api/invitations/accept/route.ts",
];

const POSTS_ENTRIES = [
  "@asym/api/posts",
  "@asym/api/posts/post",
  "@asym/api/posts/like",
  "@asym/api/posts/fire",
  "@asym/api/posts/prayer",
  "@asym/api/posts/withdraw",
  "@asym/api/admin/posts",
  "@asym/api/admin/posts/post",
  "@asym/api/admin/posts/review",
  "@asym/lib/posts/link-policy",
  "@asym/lib/html/sanitize",
  "@asym/lib/components/safe-html",
];

describe("AL-2671 hotfix: every server entry loads on a Node that cannot require() an ES module, as the hosting runtime", () => {
  it("loads each route-handler entry of packages/api, the post link policy, the HTML sanitizer and SafeHtml under --no-experimental-require-module", () => {
    const outcome = loadUnderTheFlag();
    expect(outcome.built).toBe(true);
    expect(outcome.failures).toEqual([]);
    for (const name of [
      ...POSTS_ENTRIES,
      ...SUPPORT_HUB_WILDCARDS,
      ...APP_ROUTES,
    ])
      expect(outcome.loaded, name).toContain(name);
    expect(outcome.loaded.length).toBeGreaterThan(400);
  }, 300_000);
});

describe("AL-2671 issue 2874 item 32, point 1: the gate keeps external exactly what the hosting build keeps external", () => {
  it("adds to Next's own list what withSentryConfig (all three apps) and withPayload (admin) add", () => {
    const externals = inBun(`
const { hostingExternals } = await import(process.env.GATE);
process.stdout.write(JSON.stringify([...(await hostingExternals())]));
`);
    for (const name of [
      "next",
      "react",
      "jsdom",
      "sharp",
      "pg",
      "pg-pool",
      "graphql",
      "tedious",
      "@sentry/server-runtime-injection",
      "file-type",
      "drizzle-kit",
      "json-schema-to-typescript",
    ])
      expect(externals, name).toContain(name);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32, point 2: the gate loads an external by require(), as hosting loads it", () => {
  it("fails a dual package whose CommonJS branch requires an ES module, though its ES module branch would load", () => {
    const root = fixture({
      "entry.ts": 'import dual from "dual-fixture";\nexport default dual;\n',
      "node_modules/dual-fixture/package.json": JSON.stringify({
        name: "dual-fixture",
        exports: { ".": { import: "./esm.mjs", require: "./cjs.cjs" } },
      }),
      "node_modules/dual-fixture/esm.mjs": 'export default "esm";\n',
      "node_modules/dual-fixture/cjs.cjs":
        'module.exports = require("esm-only-fixture");\n',
      "node_modules/esm-only-fixture/package.json": JSON.stringify({
        name: "esm-only-fixture",
        type: "module",
        exports: "./index.js",
      }),
      "node_modules/esm-only-fixture/index.js": 'export default "esm only";\n',
    });
    const outcome = outcomeOf(
      inBun(LOAD_FIXTURE, {
        FIXTURE: root,
        ENTRIES: JSON.stringify([
          { name: "fixture", file: path.join(root, "entry.ts") },
        ]),
        EXTERNALS: JSON.stringify(["dual-fixture"]),
      }),
    );
    expect(outcome.loaded).toEqual([]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "fixture", code: "ERR_REQUIRE_ESM" }),
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32, point 3: the gate's coverage is widened, and an export it cannot load fails", () => {
  it("lists each module a wildcard export of packages/api reaches, and every route file of the three apps", () => {
    const names = serverEntries().map((entry: { name: string }) => entry.name);
    for (const name of [...SUPPORT_HUB_WILDCARDS, ...APP_ROUTES])
      expect(names, name).toContain(name);
  });

  it("fails an export whose file is missing, instead of dropping it", () => {
    const root = fixture({
      "packages/api/package.json": JSON.stringify({
        name: "@asym/api",
        exports: { "./gone": "./src/gone.ts", "./here": "./src/here.ts" },
      }),
      "packages/api/src/here.ts": "export const here = 1;\n",
    });
    const listed = serverEntries(root, { apps: [] }).filter(
      (entry: { name: string }) => entry.name.startsWith("@asym/api/"),
    );
    expect(listed).toEqual([
      {
        name: "@asym/api/gone",
        file: path.join(root, "packages/api/src/gone.ts"),
        missing: true,
      },
      {
        name: "@asym/api/here",
        file: path.join(root, "packages/api/src/here.ts"),
        missing: false,
      },
    ]);
    const outcome = outcomeOf(
      inBun(LOAD_FIXTURE, {
        FIXTURE: root,
        ENTRIES: JSON.stringify(listed),
        EXTERNALS: JSON.stringify([]),
      }),
    );
    expect(outcome.loaded).toEqual(["@asym/api/here"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "@asym/api/gone", code: "MISSING_FILE" }),
    ]);
  }, 120_000);
});

type Resolved = { path: string; external: boolean } | undefined;
type ResolveArgs = { path: string; resolveDir: string; kind?: string };

function resolverOf(
  resolved: string,
  platform: NodeJS.Platform,
): (args: ResolveArgs) => Resolved {
  let onResolve: ((args: ResolveArgs) => Resolved) | undefined;
  hostingLayout(new Set(["react", "next"]), {
    platform,
    resolve: () => resolved,
  }).setup({
    onResolve: (
      _options: unknown,
      callback: (args: ResolveArgs) => Resolved,
    ) => {
      onResolve = callback;
    },
  });
  if (!onResolve) throw new Error("the layout registered no resolver");
  return onResolve;
}

describe("AL-2671 hotfix review B1: the gate gives the same verdict on Windows as on Linux", () => {
  it("writes an external into the bundle as a file URL, which Node's ES module loader accepts, from a Windows path and from a POSIX path", () => {
    const windows = String.raw`C:\Users\x\node_modules\.bun\react@19.3.1\node_modules\react\index.js`;
    const fromWindows = resolverOf(
      windows,
      "win32",
    )({ path: "react", resolveDir: String.raw`C:\Users\x\core` });
    expect(fromWindows).toEqual({
      path: "file:///C:/Users/x/node_modules/.bun/react@19.3.1/node_modules/react/index.js",
      external: true,
    });
    expect(fileURLToPath(fromWindows!.path, { windows: true })).toBe(windows);

    const posix =
      "/home/x/core/node_modules/.bun/react@19.3.1/node_modules/react/index.js";
    const fromPosix = resolverOf(
      posix,
      "linux",
    )({
      path: "react",
      resolveDir: "/home/x/core",
    });
    expect(fromPosix).toEqual({ path: `file://${posix}`, external: true });
    expect(fileURLToPath(fromPosix!.path, { windows: false })).toBe(posix);
  });

  it("keeps the absolute path for an external a bundled require() reaches, on each platform, since require() takes no file URL", () => {
    const windows = String.raw`C:\Users\x\node_modules\.bun\next@16.4.5\node_modules\next\constants.js`;
    expect(
      resolverOf(
        windows,
        "win32",
      )({
        path: "next/constants",
        resolveDir: String.raw`C:\Users\x\core`,
        kind: "require-call",
      }),
    ).toEqual({ path: windows, external: true });
    const posix =
      "/home/x/core/node_modules/.bun/next@16.4.5/node_modules/next/constants.js";
    expect(
      resolverOf(
        posix,
        "linux",
      )({
        path: "next/constants",
        resolveDir: "/home/x/core",
        kind: "require-call",
      }),
    ).toEqual({ path: posix, external: true });
    expect(
      resolverOf(
        posix,
        "linux",
      )({
        path: "next/constants",
        resolveDir: "/home/x/core",
        kind: "dynamic-import",
      }),
    ).toEqual({ path: `file://${posix}`, external: true });
  });

  it("starts the loader on Windows with the system variables a process needs there, and hands it no secret", () => {
    const secrets = {
      SUPABASE_SECRET_KEY: "sb_secret_fixture",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-fixture",
      RESEND_API_KEY: "re_fixture",
      GITHUB_TOKEN: "ghp_fixture",
      AWS_SECRET_ACCESS_KEY: "aws-fixture",
      DATABASE_URL: "postgresql://user:pass@db.example.test/core",
    };
    const system = {
      Path: String.raw`C:\Windows\system32;C:\Program Files\nodejs`,
      SystemRoot: String.raw`C:\Windows`,
      TEMP: String.raw`C:\Users\x\AppData\Local\Temp`,
      TMP: String.raw`C:\Users\x\AppData\Local\Temp`,
      USERPROFILE: String.raw`C:\Users\x`,
      ComSpec: String.raw`C:\Windows\system32\cmd.exe`,
    };
    const env = loaderEnvironment(
      "entries.json",
      { ...system, ...secrets },
      "win32",
    );
    const upper = new Map(
      Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]),
    );
    expect(upper.get("PATH")).toBe(system.Path);
    expect(upper.get("SYSTEMROOT")).toBe(system.SystemRoot);
    expect(upper.get("TEMP")).toBe(system.TEMP);
    expect(upper.get("TMP")).toBe(system.TMP);
    expect(upper.get("USERPROFILE")).toBe(system.USERPROFILE);
    expect(upper.get("COMSPEC")).toBe(system.ComSpec);
    expect(upper.get("SERVER_ENTRIES")).toBe("entries.json");
    for (const [name, value] of Object.entries(secrets)) {
      expect(upper.has(name), name).toBe(false);
      expect(Object.values(env), name).not.toContain(value);
    }
    expect(
      Object.keys(env).filter((key) =>
        /secret|token|service_role|api_key|password|database_url/i.test(key),
      ),
    ).toEqual([]);
  });

  it("starts the loader on Linux with its path and home, and hands it no secret", () => {
    const env = loaderEnvironment(
      "entries.json",
      {
        PATH: "/usr/bin",
        HOME: "/home/x",
        SUPABASE_SECRET_KEY: "sb_secret_fixture",
      },
      "linux",
    );
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      HOME: "/home/x",
      SERVER_ENTRIES: "entries.json",
    });
    expect(Object.values(env)).not.toContain("sb_secret_fixture");
    expect(Object.keys(env)).not.toContain("SUPABASE_SECRET_KEY");
  });
});
