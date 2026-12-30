import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  appSettings,
  localDatabase,
  localStackKeys,
  playwrightServerEnv,
  serverEnv,
  testRunEnv,
} from "../../../scripts/e2e/server-env.mjs";
import {
  environment,
  HOSTED_SUPABASE,
  LOCAL_SUPABASE,
  planted,
  plantedNames,
  startedWith,
} from "../helpers/planted-credentials";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const LOCAL_DATABASE =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const HOSTED_DATABASE =
  "postgresql://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres";

const RUNTIME = {
  PATH: "/usr/bin",
  HOME: "/home/someone",
  LC_ALL: "C.UTF-8",
  XDG_CONFIG_HOME: "/home/someone/.config",
  NODE_OPTIONS: "--max-http-header-size=16384",
  CI: "1",
};

function plantShell(supabaseUrl: string) {
  for (const [name, value] of Object.entries(planted)) {
    vi.stubEnv(name, value);
  }

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
}

const webServer = z.object({
  command: z.string(),
  env: z.record(z.string(), z.string().optional()).optional(),
});

const playwrightConfig = z.object({
  default: z.object({
    webServer: z.union([webServer, z.array(webServer)]).optional(),
  }),
});

async function serversOf(file: string) {
  vi.resetModules();

  const { default: config } = playwrightConfig.parse(
    await import(path.join(ROOT, file)),
  );

  return [config.webServer ?? []].flat();
}

async function plantedNamesReaching(file: string) {
  const reached = new Set<string>();

  for (const server of await serversOf(file)) {
    const received = startedWith({ ...process.env, ...server.env });

    for (const name of plantedNames(received)) {
      reached.add(name);
    }
  }

  return [...reached].sort();
}

function playwrightConfigs() {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      ":(glob)playwright*.config.ts",
      ":(glob)apps/*/playwright*.config.ts",
      ":(glob)tests/**/playwright*.config.ts",
    ],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\0")
    .filter(Boolean);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("FR-106: the environment a browser runner starts a server with is an allowlist", () => {
  it("keeps what a process needs to run and drops every other name of the shell, known provider or not", () => {
    expect(serverEnv({}, { ...RUNTIME, ...planted })).toEqual(RUNTIME);
  });

  it("carries what the caller names, over the shell's value, and leaves out what the caller unsets", () => {
    expect(
      serverEnv(
        {
          STRIPE_SECRET_KEY: "",
          SUPABASE_SERVICE_ROLE_KEY: "the-local-stack's-key",
          NODE_OPTIONS: "--dns-result-order=ipv4first",
          CI: undefined,
        },
        { ...RUNTIME, ...planted },
      ),
    ).toEqual({
      PATH: RUNTIME.PATH,
      HOME: RUNTIME.HOME,
      LC_ALL: RUNTIME.LC_ALL,
      XDG_CONFIG_HOME: RUNTIME.XDG_CONFIG_HOME,
      NODE_OPTIONS: "--dns-result-order=ipv4first",
      STRIPE_SECRET_KEY: "",
      SUPABASE_SERVICE_ROLE_KEY: "the-local-stack's-key",
    });
  });

  it("knows a runtime name however Windows spells it", () => {
    expect(serverEnv({}, { Path: "C:\\bin", ComSpec: "cmd.exe" })).toEqual({
      Path: "C:\\bin",
      ComSpec: "cmd.exe",
    });
  });

  it("offers the apps' own test settings, and no stack key", () => {
    expect(
      appSettings({
        ...planted,
        E2E_AUTH_BYPASS: "true",
        NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
        PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
      }),
    ).toEqual({
      E2E_AUTH_BYPASS: "true",
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
      PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
    });
  });

  it.each([
    ["ASYM_E2E_AUTH_SURFACE", "which cookie a server on another port reads"],
    ["DEMO_DELIVERY_EMAIL", "a demo persona"],
    ["DEMO_MACHINERY_EMAIL", "a demo persona"],
    ["DEMO_TICKETING_EMAIL", "a demo persona"],
    ["PAYLOAD_DATABASE_POOL_MAX", "how many connections Payload opens"],
  ])("lets the shell set %s: %s", (name) => {
    expect(appSettings({ [name]: "set" })).toEqual({ [name]: "set" });
  });

  it("offers a database only when it is on this machine", () => {
    expect(localDatabase(LOCAL_DATABASE)).toBe(LOCAL_DATABASE);
    expect(localDatabase(HOSTED_DATABASE)).toBeUndefined();
    expect(localDatabase(undefined)).toBeUndefined();
    expect(
      appSettings({ PAYLOAD_DATABASE_URI: HOSTED_DATABASE }),
    ).not.toHaveProperty("PAYLOAD_DATABASE_URI");
  });

  it("offers a stack's keys only beside a stack on this machine", () => {
    const keys = {
      SUPABASE_SERVICE_ROLE_KEY: "service",
      SUPABASE_SECRET_KEY: "secret",
    };

    expect(
      localStackKeys({ ...keys, NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE }),
    ).toEqual(keys);
    expect(
      localStackKeys({ ...keys, NEXT_PUBLIC_SUPABASE_URL: HOSTED_SUPABASE }),
    ).toEqual({});
    expect(localStackKeys(keys)).toEqual({});
  });

  it("gives a browser run its own settings too, and still no credential or stack key", () => {
    const settings = {
      PSQL_BIN: "/usr/lib/postgresql/17/bin/psql",
      PLAYWRIGHT_WORKERS: "2",
      GITHUB_STEP_SUMMARY: "/tmp/summary.md",
      AUTH_MAIL_ADMIN_PORT: "3901",
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
    };

    expect(testRunEnv({}, { ...RUNTIME, ...planted, ...settings })).toEqual({
      ...RUNTIME,
      ...settings,
    });
  });
});

describe("FR-106: no server a Playwright config starts receives a credential of the shell that ran it", () => {
  const configs = playwrightConfigs();

  it("reads the configs that start a server", () => {
    expect(configs).toContain("playwright.config.ts");
    expect(configs).toContain("playwright.guest-giving.config.ts");
  });

  it.each(configs)("%s", async (file) => {
    plantShell(HOSTED_SUPABASE);

    await expect(plantedNamesReaching(file)).resolves.toEqual([]);
  });

  it("only the journeys on a local stack take its keys, and only those", async () => {
    plantShell(LOCAL_SUPABASE);

    const taking: Record<string, string[]> = {};

    for (const file of configs) {
      const names = await plantedNamesReaching(file);

      if (names.length > 0) {
        taking[file] = names;
      }
    }

    const keys = ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"];

    expect(taking).toEqual({
      "playwright.auth-mail.config.ts": keys,
      "playwright.guest-giving.config.ts": keys,
      "playwright.public-release.config.ts": keys,
      "playwright.public-visitors.config.ts": keys,
      "tests/perf/playwright.config.ts": keys,
    });
  }, 60_000);

  it("the opt-in Stripe test proof still hands its three Stripe values to both servers, and nothing else", async () => {
    plantShell(HOSTED_SUPABASE);
    vi.stubEnv("GIVING_STRIPE_TEST_PROOF", "1");

    const servers = await serversOf("playwright.guest-giving.config.ts");
    expect(servers).toHaveLength(2);

    for (const server of servers) {
      expect(
        plantedNames(startedWith({ ...process.env, ...server.env })),
        server.command,
      ).toEqual([
        "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
        "STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET",
        "STRIPE_SECRET_KEY",
      ]);
    }
  });

  it("Playwright itself adds its own environment under a server's, so the shell's names are unset there and not only left out", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "core-server-env-"));
    const received = path.join(directory, "received.json");
    const playwright = path.join(ROOT, "node_modules/@playwright/test");

    try {
      writeFileSync(path.join(directory, "package.json"), "{}");
      writeFileSync(
        path.join(directory, "server.mjs"),
        `import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
writeFileSync(${JSON.stringify(received)}, JSON.stringify(process.env));
const server = createServer((request, response) => response.end("ready"));
server.listen(0, "127.0.0.1", () => console.log("ready"));
`,
      );
      writeFileSync(
        path.join(directory, "ready.spec.ts"),
        `import { test } from ${JSON.stringify(path.join(playwright, "index.mjs"))};
test("the server started", () => {});
`,
      );
      writeFileSync(
        path.join(directory, "playwright.config.ts"),
        `import { playwrightServerEnv } from ${JSON.stringify(path.join(ROOT, "scripts/e2e/server-env.mjs"))};
export default {
  testDir: ".",
  webServer: {
    command: ${JSON.stringify(`"${process.execPath}" server.mjs`)},
    env: playwrightServerEnv({ STRIPE_SECRET_KEY: "", GIVEN: "by the config" }),
    wait: { stdout: /ready/ },
  },
};
`,
      );

      const run = spawnSync(
        process.execPath,
        [path.join(playwright, "cli.js"), "test"],
        {
          cwd: directory,
          encoding: "utf-8",
          env: { ...process.env, ...planted },
          timeout: 45_000,
        },
      );

      expect(run.status, run.stdout + run.stderr).toBe(0);

      const env = environment.parse(
        JSON.parse(readFileSync(received, "utf-8")),
      );

      expect(plantedNames(env)).toEqual([]);
      expect(env).toMatchObject({
        PATH: process.env.PATH,
        STRIPE_SECRET_KEY: "",
        GIVEN: "by the config",
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it("unsets each name of the shell the server is not given", () => {
    const env = playwrightServerEnv(
      { GIVEN: "yes" },
      { PATH: "/bin", ...planted },
    );

    expect(Object.keys(env).sort()).toEqual(
      ["GIVEN", "PATH", ...Object.keys(planted)].sort(),
    );
    expect(Object.entries(env).filter(([, value]) => value)).toEqual([
      ["PATH", "/bin"],
      ["GIVEN", "yes"],
    ]);
  });
});
