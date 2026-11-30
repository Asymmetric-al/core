import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  hostingLayout,
  loaderEnvironment,
} from "../../../scripts/verify/server-entries-load.mjs";

const ROOT = path.resolve(__dirname, "../../..");

type Outcome = {
  built: boolean;
  loaded: string[];
  failures: Array<{
    name: string;
    code: string | number | null;
    message: string;
  }>;
};

function loadUnderTheFlag(): Outcome {
  const run = spawnSync("bun", ["scripts/verify/server-entries-load.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_BINARY: process.execPath },
  });
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  expect(line, run.stderr).toMatch(/^\{/);
  return JSON.parse(line) as Outcome;
}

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
    for (const name of POSTS_ENTRIES)
      expect(outcome.loaded, name).toContain(name);
    expect(outcome.loaded.length).toBeGreaterThan(200);
  }, 300_000);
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
